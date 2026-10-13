/**
 * Test harness: the whole application wired to fakes and an in-memory Postgres.
 *
 * Nothing here needs an account or a network. Time only moves when a test
 * moves it, so "six hours later" takes a millisecond.
 */
import { randomUUID } from 'node:crypto';
import { connectPglite } from '../src/adapters/db/client.js';
import { createStore } from '../src/adapters/db/store.js';
import {
  FakeClock,
  FakeEmail,
  FakeMessaging,
  ScriptedAgent,
  silentLogger,
} from '../src/adapters/fakes/index.js';
import type { Deps } from '../src/app/deps.js';
import { conversationLock, JOB_KINDS } from '../src/app/jobs.js';
import { confirmVerification, setInterests, setName, submitEmail } from '../src/app/onboarding.js';
import { DEFAULT_SETTINGS } from '../src/config/constants.js';
import type { ActivityId } from '../src/domain/activities.js';
import type { User } from '../src/domain/types.js';
import { Worker } from '../src/jobs/worker.js';

/** Monday 2026-10-12, 3:00pm in Austin (UTC-5). Daytime, so not in quiet hours. */
export const START = new Date('2026-10-12T20:00:00Z');

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export async function createTestApp() {
  const handle = connectPglite();
  await handle.migrate();

  const messaging = new FakeMessaging();
  const email = new FakeEmail();
  const clock = new FakeClock(START);
  // By default the "AI" echoes nothing; tests that exercise conversation set a script.
  const agent = new ScriptedAgent(() => Promise.resolve({ messages: [], followUpLevel: 0 }));

  const deps: Deps = {
    store: createStore(handle.db),
    messaging,
    email,
    agent,
    clock,
    log: silentLogger,
    settings: { ...DEFAULT_SETTINGS },
    publicBaseUrl: 'https://go.test',
    tosUrl: null,
  };
  const worker = new Worker(deps);

  let phoneCounter = 0;

  return {
    deps,
    messaging,
    email,
    clock,
    agent,
    worker,
    close: () => handle.close(),

    /** Delivers a text from `phone` and runs everything it triggers. */
    async text(phone: string, body: string, isGroup = false): Promise<void> {
      await deps.store.jobs.enqueue({
        kind: JOB_KINDS.inbound,
        payload: { phone, text: body, isGroup, eventId: randomUUID() },
        runAt: clock.now(),
        lockKey: conversationLock(phone),
      });
      await worker.runUntilIdle();
    },

    /** Moves time forward and runs every job that came due. */
    async advance(ms: number): Promise<void> {
      clock.advance(ms);
      await worker.runUntilIdle();
    },

    /** Creates a fully onboarded user with the given interests. */
    async onboardedUser(firstName: string, activities: ActivityId[]): Promise<User> {
      const phone = `+1512555${String(++phoneCounter).padStart(4, '0')}`;
      const address = `${firstName.toLowerCase()}${phoneCounter}@utexas.edu`;
      const { user } = await deps.store.users.findOrCreateByPhone(phone, clock.now());
      await setName(deps, user, firstName);
      await submitEmail(deps, (await deps.store.users.findById(user.id))!, address);
      await confirmVerification(deps, email.lastTokenFor(address)!);
      await setInterests(deps, (await deps.store.users.findById(user.id))!, {
        activities,
        other: [],
      });
      // Onboarding sends its own texts; clear them so tests see only what they cause.
      messaging.texts.length = 0;
      await deps.store.jobs.cancel(JOB_KINDS.nudge, conversationLock(phone), clock.now());
      return (await deps.store.users.findById(user.id))!;
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;
