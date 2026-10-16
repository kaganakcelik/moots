/**
 * Server entry point: reads configuration, builds the real adapters, and
 * starts the HTTP server, the background worker and, with Photon, the stream
 * that delivers inbound texts.
 *
 * This is the one file that knows which concrete implementation sits behind
 * each port. Everything else receives its dependencies from here.
 */
import { mkdirSync } from 'node:fs';
import { serve } from '@hono/node-server';
import pino from 'pino';
import { AnthropicAgent } from './adapters/anthropic/agent.js';
import { AnthropicModerator } from './adapters/anthropic/moderator.js';
import { connectPglite, connectPostgres } from './adapters/db/client.js';
import { createStore } from './adapters/db/store.js';
import { FakeEmail, FakeMessaging, systemClock } from './adapters/fakes/index.js';
import { PhotonMessaging } from './adapters/photon/client.js';
import { markRead, parsePhotonInbound } from './adapters/photon/inbound.js';
import { connectPhoton, type PhotonConnection } from './adapters/photon/spectrum.js';
import { ResendEmail } from './adapters/resend/email.js';
import type { Deps } from './app/deps.js';
import { receiveInbound } from './app/inbox.js';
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

const photon: PhotonConnection | null =
  env.MESSAGING_PROVIDER === 'photon'
    ? await connectPhoton({
        projectId: env.SPECTRUM_PROJECT_ID!,
        projectSecret: env.SPECTRUM_PROJECT_SECRET!,
      })
    : null;

function buildMessaging(): Messaging {
  if (photon) {
    return new PhotonMessaging({
      transport: photon.transport,
      lineType: photon.lineType,
      onSimulatedGroup: (to) =>
        log.warn({ to }, 'group chat simulated: Photon shared lines cannot create groups'),
    });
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
  moderator: new AnthropicModerator({ model: env.AGENT_MODEL, apiKey: env.ANTHROPIC_API_KEY }),
  clock: systemClock,
  log,
  settings: DEFAULT_SETTINGS,
  publicBaseUrl: env.PUBLIC_BASE_URL.replace(/\/$/, ''),
  tosUrl: env.TOS_URL ?? null,
};

const worker = new Worker(deps);
const app = createHttpApp({
  deps,
  adminToken: env.ADMIN_TOKEN ?? null,
  smsNumber: env.MOOTS_NUMBER ?? null,
});

let shuttingDown = false;

/**
 * Feeds every text Photon delivers into the inbox, for the life of the
 * process. If the stream ever ends on its own the server can no longer hear
 * anyone, so it exits and lets the host restart it.
 */
async function receiveFromPhoton(connection: PhotonConnection): Promise<void> {
  try {
    for await (const [space, message] of connection.messages) {
      const event = parsePhotonInbound(space, message);
      if (!event) continue;
      try {
        const raw = { space: { id: space.id, type: space.type, phone: space.phone }, event };
        if (await receiveInbound(deps, event, raw)) worker.poke();
      } catch (error) {
        log.error({ err: error, eventId: event.eventId }, 'could not save an inbound text');
        continue;
      }
      // Saved first, then "Read": a receipt never shows for a text moots lost.
      markRead(space, message).catch((error: unknown) =>
        log.warn({ err: error, eventId: event.eventId }, 'could not mark a text read'),
      );
    }
  } catch (error) {
    if (!shuttingDown) log.fatal({ err: error }, 'Photon message stream failed');
  }
  if (!shuttingDown) {
    log.fatal('Photon message stream ended; exiting so the host restarts the server');
    process.exit(1);
  }
}

worker.start();
if (photon) void receiveFromPhoton(photon);
const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  log.info(
    {
      port: info.port,
      messaging: env.MESSAGING_PROVIDER,
      ...(photon ? { photonLines: photon.lineType } : {}),
      email: env.EMAIL_PROVIDER,
      model: env.AGENT_MODEL,
    },
    'moots is running',
  );
});

/** Finish in-flight work before exiting, so a deploy does not cut a reply in half. */
async function shutdown(signal: string): Promise<void> {
  log.info({ signal }, 'shutting down');
  shuttingDown = true;
  server.close();
  // Stop taking new texts first; anything already saved is handled after a restart.
  await photon?.stop();
  await worker.stop();
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
