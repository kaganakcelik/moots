/**
 * The simulator's shared world.
 *
 * One process holds the whole application (in-memory database, real Claude
 * agent, fake messaging and email) and serves it on a local port. Every
 * simulator terminal, including the one that started it, connects as a
 * client and plays one phone. Because all terminals talk to the same world,
 * a request typed in one shows up as an invite in another.
 *
 * Time follows the real clock, so waves and nudges fire on their own, and
 * `/tick` jumps it forward for everyone.
 */
import { randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { AnthropicAgent } from '../adapters/anthropic/agent.js';
import { AnthropicModerator } from '../adapters/anthropic/moderator.js';
import { connectPglite } from '../adapters/db/client.js';
import { createStore } from '../adapters/db/store.js';
import { FakeEmail, FakeMessaging, silentLogger } from '../adapters/fakes/index.js';
import type { Deps } from '../app/deps.js';
import { conversationLock, JOB_KINDS } from '../app/jobs.js';
import { confirmVerification } from '../app/onboarding.js';
import { DEFAULT_SETTINGS } from '../config/constants.js';
import { isActivityId } from '../domain/activities.js';
import { isQuietTime, localStamp } from '../domain/time.js';
import { Worker } from '../jobs/worker.js';
import type { Clock } from '../ports/services.js';
import { seedOnboardedUser } from './seed.js';

/** What the host pushes to a terminal. */
export type SimEvent =
  /** A text from moots to the phone this terminal is playing. */
  | { type: 'text'; body: string }
  /** A text from moots to a phone no terminal is playing, shown to everyone. */
  | { type: 'elsewhere'; to: string; body: string }
  | { type: 'group'; members: string[]; body: string }
  | { type: 'email'; to: string }
  | { type: 'notice'; body: string };

export interface CommandResult {
  /** Lines to print in the terminal that sent the command. */
  lines: string[];
  /** The simulated local time, for the prompt. */
  time: string;
}

export const HELP = [
  '<text>            send a text from your phone',
  '/as <n>           become phone n in this terminal (new numbers start fresh)',
  '/verify           tap the verification link emailed to your phone',
  '/seed <n> <act>   add n onboarded users into an activity, e.g. /seed 6 basketball',
  '/tick <minutes>   jump time forward for everyone (waves, nudges, check-ins)',
  '/who              list every user and which are being played',
  '/metrics          show the counts the admin endpoint reports',
  '/help             show this',
  '/quit             leave',
];

const SEED_NAMES = [
  'Sam',
  'Alex',
  'Jordan',
  'Maya',
  'Eli',
  'Ava',
  'Leo',
  'Zoe',
  'Ian',
  'Uma',
  'Raj',
  'Kai',
];

/** Phones 1..99 are for people at terminals; seeded users start at 101. */
const FIRST_SEEDED = 101;

export const phoneFor = (n: number) => `+1512555${String(n).padStart(4, '0')}`;
const numberOf = (phone: string) => Number(phone.slice(-4));

/** The real clock plus whatever `/tick` has added. */
class SkippableClock implements Clock {
  private offsetMs = 0;
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
  skip(ms: number): void {
    this.offsetMs += ms;
  }
}

type Listener = (event: SimEvent) => void;

export async function startSimHost(port: number): Promise<{ close: () => Promise<void> }> {
  const database = connectPglite();
  await database.migrate();

  const clock = new SkippableClock();
  const messaging = new FakeMessaging();
  const email = new FakeEmail();
  const deps: Deps = {
    store: createStore(database.db),
    messaging,
    email,
    agent: new AnthropicAgent({
      model: process.env.AGENT_MODEL ?? 'claude-haiku-5-5',
      timeZone: DEFAULT_SETTINGS.timeZone,
      log: silentLogger,
      apiKey: process.env.ANTHROPIC_API_KEY || undefined,
    }),
    moderator: new AnthropicModerator({
      model: process.env.AGENT_MODEL ?? 'claude-haiku-5-5',
      apiKey: process.env.ANTHROPIC_API_KEY || undefined,
    }),
    clock,
    log: {
      ...silentLogger,
      // Errors are the one thing worth seeing while simulating.
      error: (obj, msg) =>
        broadcast({ type: 'notice', body: `! ${msg ?? ''} ${JSON.stringify(obj)}` }),
    },
    settings: { ...DEFAULT_SETTINGS },
    publicBaseUrl: 'http://sim.local',
    tosUrl: null,
  };
  const worker = new Worker(deps, { pollMs: 1000 });

  /** Terminals currently playing each phone number. */
  const listeners = new Map<number, Set<Listener>>();
  let seeded = FIRST_SEEDED - 1;
  /** True while seeding, whose onboarding texts nobody needs to see. */
  let muted = false;

  const time = () => localStamp(clock.now(), DEFAULT_SETTINGS.timeZone);
  /**
   * Invites and nudges are held overnight, which looks like a bug when
   * simulating late in the evening, so terminals are told when it applies.
   */
  const quietNotice = () =>
    isQuietTime(clock.now(), {
      start: DEFAULT_SETTINGS.quietHoursStart,
      end: DEFAULT_SETTINGS.quietHoursEnd,
      timeZone: DEFAULT_SETTINGS.timeZone,
    })
      ? `it is ${time()}, inside quiet hours (11pm to 8am): moots holds invites and nudges until 8am. use /tick to jump to daytime.`
      : null;
  const isPlayed = (n: number) => (listeners.get(n)?.size ?? 0) > 0;
  const sendTo = (n: number, event: SimEvent) => listeners.get(n)?.forEach((l) => l(event));
  function broadcast(event: SimEvent): void {
    for (const set of listeners.values()) set.forEach((l) => l(event));
  }

  /** "Sam (101)": how a phone is named in other people's terminals. */
  async function label(phone: string): Promise<string> {
    const user = await deps.store.users.findByPhone(phone);
    return `${user?.firstName ?? 'phone'} (${numberOf(phone)})`;
  }

  messaging.onSend = (event) => {
    if (muted) return;
    void (async () => {
      if ('id' in event) {
        const members = await Promise.all(event.to.map(label));
        broadcast({ type: 'group', members, body: event.body });
      } else if ('added' in event) {
        broadcast({ type: 'notice', body: `group chat: + ${await label(event.added)}` });
      } else if ('groupBody' in event) {
        const group = messaging.groups.find((g) => g.id === event.chatId);
        const members = await Promise.all((group?.to ?? []).map(label));
        broadcast({ type: 'group', members, body: event.groupBody });
      } else if (isPlayed(numberOf(event.to))) {
        sendTo(numberOf(event.to), { type: 'text', body: event.body });
      } else {
        // Nobody is playing this phone, so show the text to everyone. This is
        // how invites to seeded users become visible.
        broadcast({ type: 'elsewhere', to: await label(event.to), body: event.body });
      }
    })();
  };

  email.onSend = ({ to }) => {
    if (muted) return;
    void (async () => {
      // Tell whichever terminal is waiting on this address.
      for (const n of listeners.keys()) {
        const user = await deps.store.users.findByPhone(phoneFor(n));
        const pending = user && (await deps.store.verifications.latestPendingForUser(user.id));
        if (pending?.email === to) sendTo(n, { type: 'email', to });
      }
    })();
  };

  async function runCommand(n: number, line: string): Promise<string[]> {
    const phone = phoneFor(n);
    const [command, ...args] = line.trim().split(/\s+/);
    if (!command) return [];

    if (!command.startsWith('/')) {
      await deps.store.jobs.enqueue({
        kind: JOB_KINDS.inbound,
        payload: {
          phone,
          text: line.trim(),
          isGroup: false,
          eventId: randomUUID(),
          line: null,
          reaction: null,
        },
        runAt: clock.now(),
        lockKey: conversationLock(phone),
      });
      worker.poke();
      return [];
    }

    switch (command) {
      case '/verify': {
        const user = await deps.store.users.findByPhone(phone);
        const pending = user && (await deps.store.verifications.latestPendingForUser(user.id));
        const token = pending && email.lastTokenFor(pending.email);
        if (!token) return ['no verification link waiting for this phone'];
        const result = await confirmVerification(deps, token);
        return [`tapped the link: ${result.ok ? 'verified' : result.reason}`];
      }

      case '/seed': {
        const count = Number(args[0]);
        const activity = args[1] ?? '';
        if (!Number.isInteger(count) || count < 1 || count > 50 || !isActivityId(activity)) {
          return ['usage: /seed 6 basketball   (activity ids are in src/domain/activities.ts)'];
        }
        muted = true;
        try {
          for (let i = 0; i < count; i++) {
            const id = ++seeded;
            const firstName = SEED_NAMES[(id - FIRST_SEEDED) % SEED_NAMES.length]!;
            await seedOnboardedUser(deps, email, {
              phone: phoneFor(id),
              firstName,
              email: `${firstName.toLowerCase()}${id}@utexas.edu`,
              activities: [activity],
            });
          }
        } finally {
          muted = false;
        }
        broadcast({
          type: 'notice',
          body: `${count} users into ${activity} were added (phones ${seeded - count + 1} to ${seeded}). Texts to them show up here; use /as to answer as one.`,
        });
        return [];
      }

      case '/tick': {
        const minutes = Number(args[0]);
        if (!Number.isFinite(minutes) || minutes <= 0) return ['usage: /tick 10'];
        clock.skip(minutes * 60_000);
        broadcast({ type: 'notice', body: `time jumped ${minutes} min, now ${time()}` });
        const quiet = quietNotice();
        if (quiet) broadcast({ type: 'notice', body: quiet });
        worker.poke();
        return [];
      }

      case '/who': {
        const lines: string[] = [];
        for (let i = 1; i <= Math.max(seeded, 99); i++) {
          const user = await deps.store.users.findByPhone(phoneFor(i));
          if (!user) continue;
          const interests = await deps.store.users.getInterests(user.id);
          lines.push(
            `${i}: ${user.firstName ?? '(no name)'} · ${user.onboardingStep} · ` +
              `${interests.categories.join(', ') || 'no interests'}${isPlayed(i) ? ' · at a terminal' : ''}`,
          );
        }
        return lines.length > 0 ? lines : ['nobody yet'];
      }

      case '/metrics':
        return JSON.stringify(await deps.store.metrics(), null, 2).split('\n');

      default:
        return HELP;
    }
  }

  const app = new Hono();

  app.get('/ping', (c) => c.json({ sim: true }));

  /** Picks a phone for a new terminal: the one asked for, or the lowest not in use. */
  app.post('/join', async (c) => {
    const { want } = await c.req.json<{ want?: number }>();
    let n = want;
    if (!n) for (n = 1; isPlayed(n); n++);
    return c.json({ n, time: time(), notice: quietNotice() });
  });

  app.post('/command', async (c) => {
    const { n, line } = await c.req.json<{ n: number; line: string }>();
    try {
      return c.json({ lines: await runCommand(n, line), time: time() } satisfies CommandResult);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ lines: [`error: ${message}`], time: time() } satisfies CommandResult);
    }
  });

  /** A terminal's live feed for one phone, held open until it disconnects. */
  app.get('/events/:n', (c) => {
    const n = Number(c.req.param('n'));
    return streamSSE(c, async (stream) => {
      // The current time rides along so every terminal's prompt stays in step.
      const listener: Listener = (event) =>
        void stream.writeSSE({ data: JSON.stringify({ event, time: time() }) });
      const set = listeners.get(n) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(n, set);

      await new Promise<void>((resolve) => {
        // A periodic comment keeps the connection from idling out.
        const keepAlive = setInterval(() => void stream.write(': ping\n\n'), 20_000);
        stream.onAbort(() => {
          clearInterval(keepAlive);
          resolve();
        });
      });
      set.delete(listener);
    });
  });

  const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
  worker.start();

  return {
    async close() {
      server.close();
      await worker.stop();
      await database.close();
    },
  };
}
