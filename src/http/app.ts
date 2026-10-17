/**
 * The HTTP surface of the server.
 *
 *   GET  /verify/:token    the email verification page (does not verify)
 *   POST /verify/:token    the confirm button (verifies)
 *   GET  /health           liveness check for the host
 *   GET  /admin/*          metrics and flags, behind a bearer token
 *   POST /admin/send       one text from moots to one existing user, same token
 *
 * Inbound texts do not come through HTTP: Photon delivers them over the SDK
 * stream that main.ts consumes. Handlers here do as little as possible:
 * authenticate, validate, hand off to a use case, and respond. No product
 * logic lives in this file.
 */
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { sendAdminText } from '../app/admin.js';
import type { Deps } from '../app/deps.js';
import { checkVerificationLink, confirmVerification } from '../app/onboarding.js';
import { confirmPage, problemPage, successPage } from './pages.js';

export interface HttpOptions {
  deps: Deps;
  /** Bearer token for /admin. When null the admin routes are disabled. */
  adminToken: string | null;
  /** Our number, for the "Back to iMessage" button. */
  smsNumber: string | null;
}

const AdminSendBody = z.object({ phone: z.string(), body: z.string() });

function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createHttpApp(options: HttpOptions): Hono {
  const { deps } = options;
  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true }));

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

  app.post('/admin/send', async (c) => {
    const parsed = AdminSendBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, reason: 'invalid_body' }, 400);
    const result = await sendAdminText(deps, parsed.data.phone, parsed.data.body);
    if (result.ok) {
      deps.log.info({ phone: parsed.data.phone }, 'admin text sent');
      return c.json(result);
    }
    const status = { invalid_body: 400, unknown_user: 404, opted_out: 409 } as const;
    return c.json(result, status[result.reason]);
  });

  app.onError((error, c) => {
    deps.log.error({ path: c.req.path, err: String(error) }, 'request failed');
    return c.json({ error: 'internal error' }, 500);
  });

  return app;
}
