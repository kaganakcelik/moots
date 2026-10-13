/**
 * Server entry point: reads configuration, builds the real adapters, and
 * starts the HTTP server and the background worker.
 *
 * This is the one file that knows which concrete implementation sits behind
 * each port. Everything else receives its dependencies from here.
 */
import { mkdirSync } from 'node:fs';
import { serve } from '@hono/node-server';
import pino from 'pino';
import { AnthropicAgent } from './adapters/anthropic/agent.js';
import { connectPglite, connectPostgres } from './adapters/db/client.js';
import { createStore } from './adapters/db/store.js';
import { FakeEmail, FakeMessaging, systemClock } from './adapters/fakes/index.js';
import { LinqMessaging } from './adapters/linq/client.js';
import { ResendEmail } from './adapters/resend/email.js';
import type { Deps } from './app/deps.js';
import { DEFAULT_SETTINGS } from './config/constants.js';
import { loadEnv } from './config/env.js';
import { createHttpApp } from './http/app.js';
import { Worker } from './jobs/worker.js';
import type { EmailSender, Messaging } from './ports/services.js';

const env = loadEnv();
const log = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : 'info',
  ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
});

// Without DATABASE_URL (local development) data lives in an on-disk PGlite.
if (!env.DATABASE_URL) mkdirSync('.data', { recursive: true });
const database = env.DATABASE_URL
  ? connectPostgres(env.DATABASE_URL)
  : connectPglite('.data/pglite');
await database.migrate();

function buildMessaging(): Messaging {
  if (env.MESSAGING_PROVIDER === 'linq') {
    return new LinqMessaging({ apiKey: env.LINQ_API_KEY!, fromNumber: env.LINQ_FROM_NUMBER! });
  }
  // The "console" provider prints texts instead of sending them.
  const fake = new FakeMessaging();
  fake.onSend = (event) => log.info(event, 'text (not sent: MESSAGING_PROVIDER=console)');
  return fake;
}

function buildEmail(): EmailSender {
  if (env.EMAIL_PROVIDER === 'resend') {
    return new ResendEmail({ apiKey: env.RESEND_API_KEY!, from: env.EMAIL_FROM });
  }
  const fake = new FakeEmail();
  fake.onSend = (email) => log.info(email, 'email (not sent: EMAIL_PROVIDER=console)');
  return fake;
}

const deps: Deps = {
  store: createStore(database.db),
  messaging: buildMessaging(),
  email: buildEmail(),
  agent: new AnthropicAgent({
    model: env.AGENT_MODEL,
    timeZone: DEFAULT_SETTINGS.timeZone,
    log,
    apiKey: env.ANTHROPIC_API_KEY,
  }),
  clock: systemClock,
  log,
  settings: DEFAULT_SETTINGS,
  publicBaseUrl: env.PUBLIC_BASE_URL.replace(/\/$/, ''),
  tosUrl: env.TOS_URL ?? null,
};

const worker = new Worker(deps);
const app = createHttpApp({
  deps,
  onInbound: () => worker.poke(),
  linqWebhookSecret: env.LINQ_WEBHOOK_SECRET ?? null,
  adminToken: env.ADMIN_TOKEN ?? null,
  smsNumber: env.LINQ_FROM_NUMBER ?? null,
});

worker.start();
const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  log.info(
    {
      port: info.port,
      messaging: env.MESSAGING_PROVIDER,
      email: env.EMAIL_PROVIDER,
      model: env.AGENT_MODEL,
    },
    'moots is running',
  );
});

/** Finish in-flight work before exiting, so a deploy does not cut a reply in half. */
async function shutdown(signal: string): Promise<void> {
  log.info({ signal }, 'shutting down');
  server.close();
  await worker.stop();
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
