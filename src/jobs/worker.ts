/**
 * The background worker: runs jobs from the `jobs` table when they come due.
 *
 * All timed and asynchronous work goes through here: handling an inbound
 * text, the next wave of invites, a nudge, settling a request, the post-meetup
 * check-in. Jobs live in the database, so a restart loses nothing; the worker
 * simply picks up whatever is due when it comes back.
 *
 * Jobs that share a lock key (everything for one phone number) run strictly
 * one after another. Jobs with different keys run side by side, so one slow
 * AI reply does not hold up other users.
 *
 * This serialization is in-process. Running more than one server instance
 * would need a database-level lock per key; see docs/known-issues.md.
 */
import { handleInbound, handleNudge } from '../app/conversation.js';
import type { Deps } from '../app/deps.js';
import { settleInterestsPoll } from '../app/interestsPoll.js';
import {
  CheckinPayload,
  GroupPayload,
  InboundPayload,
  JOB_KINDS,
  NudgePayload,
  PollSettlePayload,
  SettlePayload,
  UpdateNoticePayload,
  WavePayload,
} from '../app/jobs.js';
import {
  sendCheckins,
  sendUpdateNotice,
  sendWave,
  settleRequest,
  syncGroup,
} from '../app/requests.js';
import type { Job } from '../domain/types.js';

type Handler = (deps: Deps, payload: unknown) => Promise<void>;

const HANDLERS: Record<string, Handler> = {
  [JOB_KINDS.inbound]: (deps, p) => handleInbound(deps, InboundPayload.parse(p)),
  [JOB_KINDS.nudge]: (deps, p) => handleNudge(deps, NudgePayload.parse(p).messageId),
  [JOB_KINDS.wave]: (deps, p) => {
    const { requestId, wave } = WavePayload.parse(p);
    return sendWave(deps, requestId, wave);
  },
  [JOB_KINDS.settle]: (deps, p) => settleRequest(deps, SettlePayload.parse(p).requestId),
  [JOB_KINDS.group]: (deps, p) => syncGroup(deps, GroupPayload.parse(p).requestId),
  [JOB_KINDS.updateNotice]: (deps, p) => {
    const { requestId, updatedAt } = UpdateNoticePayload.parse(p);
    return sendUpdateNotice(deps, requestId, updatedAt);
  },
  [JOB_KINDS.checkin]: (deps, p) => sendCheckins(deps, CheckinPayload.parse(p).requestId),
  [JOB_KINDS.pollSettle]: (deps, p) => settleInterestsPoll(deps, PollSettlePayload.parse(p).userId),
};

export interface WorkerOptions {
  /** How often to look for due jobs. */
  pollMs?: number;
  /** Most jobs in progress at once. */
  maxInFlight?: number;
}

export class Worker {
  private readonly pollMs: number;
  private readonly maxInFlight: number;
  /** The tail of the queue for each lock key. A new job for a key waits on it. */
  private readonly chains = new Map<string, Promise<void>>();
  private inFlight = 0;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly deps: Deps,
    options: WorkerOptions = {},
  ) {
    this.pollMs = options.pollMs ?? 2000;
    this.maxInFlight = options.maxInFlight ?? 20;
  }

  /** Starts polling. Call once at server startup. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.poke(), this.pollMs);
    this.poke();
  }

  /** Stops polling and waits for jobs already in progress to finish. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.drain();
  }

  /**
   * Looks for due jobs now instead of waiting for the next poll. main.ts
   * calls this after saving an inbound text so the reply is not delayed.
   */
  poke(): void {
    this.tick().catch((error) => {
      this.deps.log.error({ err: String(error) }, 'worker tick failed');
    });
  }

  /**
   * Runs every job that is due, including jobs those jobs enqueue for "now",
   * and returns when nothing due is left. Used by tests and the simulator,
   * where time is advanced by hand.
   */
  async runUntilIdle(): Promise<void> {
    for (;;) {
      const claimed = await this.tick();
      await this.drain();
      if (claimed === 0) return;
    }
  }

  /** Claims due jobs and starts them. Returns how many were claimed. */
  private async tick(): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      const capacity = this.maxInFlight - this.inFlight;
      if (capacity <= 0) return 0;
      const due = await this.deps.store.jobs.claimDue(this.deps.clock.now(), capacity);
      for (const job of due) this.schedule(job);
      return due.length;
    } finally {
      this.ticking = false;
    }
  }

  /** Queues a job behind any other job with the same lock key. */
  private schedule(job: Job): void {
    const key = job.lockKey ?? `job:${job.id}`;
    const previous = this.chains.get(key) ?? Promise.resolve();
    this.inFlight++;
    const next = previous
      .then(() => this.execute(job))
      .finally(() => {
        this.inFlight--;
        if (this.chains.get(key) === next) this.chains.delete(key);
      });
    this.chains.set(key, next);
  }

  private async drain(): Promise<void> {
    while (this.chains.size > 0) await Promise.all(this.chains.values());
  }

  /** Runs one job and records the outcome. Never throws. */
  private async execute(job: Job): Promise<void> {
    const { store, clock, log, settings } = this.deps;
    try {
      const handler = HANDLERS[job.kind];
      if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
      await handler(this.deps, job.payload);
      await store.jobs.complete(job.id, clock.now());
    } catch (error) {
      const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
      const attempt = job.attempts + 1;
      const now = clock.now();
      log.error({ jobId: job.id, kind: job.kind, attempt, err: message }, 'job failed');
      try {
        if (attempt >= settings.jobMaxAttempts) {
          await store.jobs.fail(job.id, message, null, now);
          // A job that keeps failing needs a person to look at it.
          await store.flags.create({
            userId: null,
            reason: `job failed permanently: ${job.kind}`,
            detail: `job ${job.id}\n${message}`,
            at: now,
          });
        } else {
          // 30s, 1m, 2m, 4m: long enough for a provider blip to pass.
          const backoffMs = 30_000 * 2 ** (attempt - 1);
          await store.jobs.fail(job.id, message, new Date(now.getTime() + backoffMs), now);
        }
      } catch (recordError) {
        log.error({ jobId: job.id, err: String(recordError) }, 'could not record job failure');
      }
    }
  }
}
