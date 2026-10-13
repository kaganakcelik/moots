/**
 * The HTTP surface of the server.
 *
 *   POST /webhooks/linq    inbound texts from Linq
 *   GET  /verify/:token    the email verification page (does not verify)
 *   POST /verify/:token    the confirm button (verifies)
 *   GET  /health           liveness check for the host
 *   GET  /admin/*          metrics and flags, behind a bearer token
 *
 * Handlers here do as little as possible: authenticate, validate, hand off to
 * a use case or enqueue a job, and respond. No product logic lives in this file.
 */
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { parseLinqInbound, verifyLinqSignature } from '../adapters/linq/webhook.js';
import type { Deps } from '../app/deps.js';
import { conversationLock, JOB_KINDS } from '../app/jobs.js';
import { checkVerificationLink, confirmVerification } from '../app/onboarding.js';
import { confirmPage, problemPage, successPage } from './pages.js';

export interface HttpOptions {
  deps: Deps;
  /** Called after an inbound text is saved, so the worker handles it without waiting for its next poll. */
  onInbound: () => void;
  /** Linq's webhook signing secret. When null the webhook route is disabled. */
  linqWebhookSecret: string | null;
  /** Bearer token for /admin. When null the admin routes are disabled. */
  adminToken: string | null;
  /** Our number, for the "Back to iMessage" button. */
  smsNumber: string | null;
}

function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createHttpApp(options: HttpOptions): Hono {
  const { deps } = options;
  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/webhooks/linq', async (c) => {
    if (!options.linqWebhookSecret) return c.notFound();

    // The signature covers the exact bytes sent, so read the body as text
    // and verify before parsing it as JSON.
    const raw = await c.req.text();
    const valid = verifyLinqSignature(
      options.linqWebhookSecret,
      {
        id: c.req.header('webhook-id'),
        timestamp: c.req.header('webhook-timestamp'),
        signature: c.req.header('webhook-signature'),
      },
      raw,
      deps.clock.now(),
    );
    if (!valid) return c.json({ error: 'invalid signature' }, 401);

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid json' }, 400);
    }

    const inbound = parseLinqInbound(payload);
    // Events we do not act on (receipts, chat updates) are acknowledged so
    // Linq does not retry them.
    if (!inbound) return c.json({ ok: true, handled: false });

    // Inbox first: the event is stored before we acknowledge it, so a crash
    // after this point cannot lose the text. A repeat delivery of the same
    // event id is dropped here.
    const now = deps.clock.now();
    const isNew = await deps.store.inbox.insertIfNew(inbound.eventId, payload, now);
    if (isNew) {
      await deps.store.jobs.enqueue({
        kind: JOB_KINDS.inbound,
        payload: inbound,
        runAt: now,
        lockKey: conversationLock(inbound.phone),
      });
      options.onInbound();
    }
    // Answer right away. Linq allows 10 seconds; the AI reply happens in the worker.
    return c.json({ ok: true, handled: isNew });
  });

  // Opening the link only shows a page. University mail scanners open every
  // link in an email, so verification must wait for the button press below.
  app.get('/verify/:token', async (c) => {
    const status = await checkVerificationLink(deps, c.req.param('token'));
    if (status === 'valid') return c.html(confirmPage());
    if (status === 'used') return c.html(successPage(options.smsNumber));
    return c.html(problemPage(status), status === 'invalid' ? 404 : 410);
  });

  app.post('/verify/:token', async (c) => {
    const result = await confirmVerification(deps, c.req.param('token'));
    if (result.ok) return c.html(successPage(options.smsNumber));
    return c.html(problemPage(result.reason), result.reason === 'invalid' ? 404 : 410);
  });

  app.use('/admin/*', async (c, next) => {
    if (!options.adminToken) return c.notFound();
    const given = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
    if (!tokensMatch(given, options.adminToken)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  app.get('/admin/metrics', async (c) => c.json(await deps.store.metrics()));
  app.get('/admin/flags', async (c) => c.json(await deps.store.flags.listOpen()));

  app.onError((error, c) => {
    deps.log.error({ path: c.req.path, err: String(error) }, 'request failed');
    return c.json({ error: 'internal error' }, 500);
  });

  return app;
}
