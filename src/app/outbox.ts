/**
 * The single path by which moots sends a one-to-one text.
 *
 * Every outbound text goes through `sendText`, which is what guarantees the
 * three rules that apply to all of them: opted-out users are not texted, every
 * text is logged, and a text with a follow-up level above 0 gets a nudge
 * scheduled. A poll is sent the same way (`options.poll`), so the same rules
 * hold for it.
 */
import { nudgeTime } from '../domain/followUp.js';
import type { FollowUpLevel, Message, MessageKind, User } from '../domain/types.js';
import type { Deps } from './deps.js';
import { conversationLock, JOB_KINDS } from './jobs.js';

export interface SendOptions {
  kind: Exclude<MessageKind, 'user'>;
  /**
   * Stable across retries of the same logical send, so that if a job is
   * retried after a partial failure the provider drops the duplicate.
   */
  idempotencyKey: string;
  level?: FollowUpLevel;
  requestId?: string | null;
  /** When a reply stops being useful (usually an event start). Shortens level 2. */
  deadline?: Date | null;
  /** Send even to an opted-out user. Only for the opt-out confirmation itself. */
  force?: boolean;
  /**
   * Send an iMessage poll instead of a text. `body` is then only what is
   * logged, so the history shows what was asked.
   */
  poll?: { title: string; options: string[] };
}

/** Sends a text, records it, and schedules its nudge. Returns null if suppressed. */
export async function sendText(
  deps: Deps,
  user: User,
  body: string,
  options: SendOptions,
): Promise<Message | null> {
  if (user.optedOutAt && !options.force) {
    deps.log.info({ userId: user.id, kind: options.kind }, 'send suppressed: user opted out');
    return null;
  }

  const now = deps.clock.now();
  const level = options.level ?? 0;
  const sent = options.poll
    ? await deps.messaging.sendPoll(
        user.phone,
        options.poll.title,
        options.poll.options,
        options.idempotencyKey,
        user.linePhone,
      )
    : await deps.messaging.sendText(user.phone, body, options.idempotencyKey, user.linePhone);
  const message = await deps.store.messages.insert({
    userId: user.id,
    direction: 'outbound',
    kind: options.kind,
    body,
    followUpLevel: level,
    requestId: options.requestId ?? null,
    providerMessageId: sent.providerMessageId,
    createdAt: now,
  });

  // Only the newest question matters: a new text replaces any nudge still
  // pending for an older one, so a user is never nudged about two things.
  const lock = conversationLock(user.phone);
  await deps.store.jobs.cancel(JOB_KINDS.nudge, lock, now);

  const { settings } = deps;
  const nudgeAt = nudgeTime(
    level,
    now,
    {
      level1DelayMs: settings.nudgeDelayLevel1Ms,
      level2DelayMs: settings.nudgeDelayLevel2Ms,
      minDelayMs: settings.nudgeMinDelayMs,
      quiet: {
        start: settings.quietHoursStart,
        end: settings.quietHoursEnd,
        timeZone: settings.timeZone,
      },
    },
    options.deadline,
  );
  if (nudgeAt) {
    await deps.store.jobs.enqueue({
      kind: JOB_KINDS.nudge,
      payload: { messageId: message.id },
      runAt: nudgeAt,
      lockKey: lock,
    });
  }
  return message;
}
