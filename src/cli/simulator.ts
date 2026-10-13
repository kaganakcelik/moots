/**
 * `npm run sim`: text moots from the terminal.
 *
 * Runs the whole application in one process with an in-memory database, the
 * real Claude agent, and fake messaging and email that print instead of
 * sending. You play any number of phones, and time moves only when you say
 * so, which makes it possible to watch invite waves, nudges and check-ins
 * without waiting for them.
 *
 * Needs Claude credentials (ANTHROPIC_API_KEY, or an `ant auth login`
 * profile). Nothing else.
 */
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { AnthropicAgent } from '../adapters/anthropic/agent.js';
import { connectPglite } from '../adapters/db/client.js';
import { createStore } from '../adapters/db/store.js';
import { FakeClock, FakeEmail, FakeMessaging, silentLogger } from '../adapters/fakes/index.js';
import type { Deps } from '../app/deps.js';
import { conversationLock, JOB_KINDS } from '../app/jobs.js';
import { confirmVerification } from '../app/onboarding.js';
import { DEFAULT_SETTINGS } from '../config/constants.js';
import { isActivityId } from '../domain/activities.js';
import { localStamp } from '../domain/time.js';
import { Worker } from '../jobs/worker.js';
import { seedOnboardedUser } from './seed.js';

const HELP = `
  <text>            send a text from the current phone
  /as <n>           switch to phone number n (1, 2, 3, ...); new numbers start fresh
  /verify           tap the verification link most recently emailed to the current phone
  /seed <n> <act>   add n onboarded users interested in an activity, e.g. /seed 6 basketball
  /tick <minutes>   move time forward and run whatever came due (waves, nudges, check-ins)
  /who              list every user
  /metrics          show the counts the admin endpoint reports
  /help             show this
  /quit             exit
`;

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

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const phoneFor = (n: number) => `+1512555${String(n).padStart(4, '0')}`;

const database = connectPglite();
await database.migrate();

const clock = new FakeClock(new Date());
const messaging = new FakeMessaging();
const email = new FakeEmail();

messaging.onSend = (event) => {
  if ('id' in event) {
    console.log(
      `\n  \x1b[35mgroup chat\x1b[0m with ${event.to.join(', ')}\n  \x1b[35m▌\x1b[0m ${event.body}`,
    );
  } else {
    console.log(`\n  \x1b[34mmoots → ${event.to}\x1b[0m\n  \x1b[34m▌\x1b[0m ${event.body}`);
  }
};
email.onSend = ({ to, link }) => {
  console.log(dim(`\n  email → ${to}: ${link}   (type /verify to tap it)`));
};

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
  clock,
  // Errors are the one thing worth seeing while simulating.
  log: {
    ...silentLogger,
    error: (obj, msg) => console.error(dim(`  ! ${msg ?? ''} ${JSON.stringify(obj)}`)),
  },
  settings: { ...DEFAULT_SETTINGS },
  publicBaseUrl: 'http://sim.local',
  tosUrl: null,
};
const worker = new Worker(deps);

let current = 1;
let seeded = 100;

async function handle(line: string): Promise<boolean> {
  const [command, ...args] = line.trim().split(/\s+/);
  if (!command) return true;

  if (!command.startsWith('/')) {
    await deps.store.jobs.enqueue({
      kind: JOB_KINDS.inbound,
      payload: {
        phone: phoneFor(current),
        text: line.trim(),
        isGroup: false,
        eventId: randomUUID(),
      },
      runAt: clock.now(),
      lockKey: conversationLock(phoneFor(current)),
    });
    await worker.runUntilIdle();
    return true;
  }

  switch (command) {
    case '/quit':
      return false;

    case '/as': {
      const n = Number(args[0]);
      if (!Number.isInteger(n) || n < 1) console.log('  usage: /as 2');
      else current = n;
      break;
    }

    case '/verify': {
      const user = await deps.store.users.findByPhone(phoneFor(current));
      const pending = user && (await deps.store.verifications.latestPendingForUser(user.id));
      const token = pending && email.lastTokenFor(pending.email);
      if (!token) {
        console.log('  no verification link waiting for this phone');
        break;
      }
      const result = await confirmVerification(deps, token);
      console.log(dim(`  tapped the link: ${result.ok ? 'verified' : result.reason}`));
      await worker.runUntilIdle();
      break;
    }

    case '/seed': {
      const count = Number(args[0]);
      const activity = args[1] ?? '';
      if (!Number.isInteger(count) || count < 1 || !isActivityId(activity)) {
        console.log('  usage: /seed 6 basketball   (activity ids are in src/domain/activities.ts)');
        break;
      }
      const quiet = messaging.onSend;
      messaging.onSend = null; // seeding sends onboarding texts nobody needs to see
      const emailQuiet = email.onSend;
      email.onSend = null;
      for (let i = 0; i < count; i++) {
        const n = ++seeded;
        const firstName = SEED_NAMES[(n - 101) % SEED_NAMES.length]!;
        await seedOnboardedUser(deps, email, {
          phone: phoneFor(n),
          firstName,
          email: `${firstName.toLowerCase()}${n}@utexas.edu`,
          activities: [activity],
        });
      }
      messaging.onSend = quiet;
      email.onSend = emailQuiet;
      console.log(
        dim(
          `  added ${count} users into ${activity} (phones ${seeded - count + 1}..${seeded}; reply as one with /as)`,
        ),
      );
      break;
    }

    case '/tick': {
      const minutes = Number(args[0]);
      if (!Number.isFinite(minutes) || minutes <= 0) {
        console.log('  usage: /tick 10');
        break;
      }
      clock.advance(minutes * 60_000);
      await worker.runUntilIdle();
      break;
    }

    case '/who': {
      for (let n = 1; n <= seeded; n++) {
        const user = await deps.store.users.findByPhone(phoneFor(n));
        if (!user) continue;
        const interests = await deps.store.users.getInterests(user.id);
        console.log(
          dim(
            `  ${n}: ${user.firstName ?? '(no name)'} · ${user.onboardingStep} · ${interests.activities.join(', ') || 'no interests'}`,
          ),
        );
      }
      break;
    }

    case '/metrics':
      console.log(dim(JSON.stringify(await deps.store.metrics(), null, 2)));
      break;

    default:
      console.log(HELP);
  }
  return true;
}

console.log(`moots simulator. Type a message to text moots, or /help.`);
if (!process.env.ANTHROPIC_API_KEY) {
  console.log(
    dim(
      '  ANTHROPIC_API_KEY is not set. Unless you are logged in with `ant auth login`, moots will\n' +
        '  answer every text with its fallback message. Put the key in .env to talk to the real agent.',
    ),
  );
}
const readline = createInterface({ input: process.stdin, output: process.stdout });
// With piped input the interface closes at end of input while lines are still
// queued, and prompting a closed interface throws.
let inputClosed = false;
readline.on('close', () => (inputClosed = true));
const showPrompt = () => {
  if (inputClosed) return;
  const stamp = localStamp(clock.now(), DEFAULT_SETTINGS.timeZone);
  readline.setPrompt(`\n${dim(stamp)} phone ${current} > `);
  readline.prompt();
};

showPrompt();
// Iterating the interface (rather than asking one question at a time) also
// works when input is piped in, which makes scripted runs possible.
for await (const line of readline) {
  try {
    if (!(await handle(line))) break;
  } catch (error) {
    console.error(`  error: ${error instanceof Error ? error.message : String(error)}`);
  }
  showPrompt();
}
readline.close();
await database.close();
