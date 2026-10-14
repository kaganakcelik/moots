/**
 * The HTTP surface of the server.
 *
 *   GET  /verify/:token    the email verification page (does not verify)
 *   POST /verify/:token    the confirm button (verifies)
 *   GET  /health           liveness check for the host
 *   GET  /admin/*          metrics and flags, behind a bearer token
 *
 * Inbound texts do not come through HTTP: Photon delivers them over the SDK
 * stream that main.ts consumes. Handlers here do as little as possible:
 * authenticate, validate, hand off to a use case, and respond. No product
 * logic lives in this file.
 */
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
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

  app.onError((error, c) => {
    deps.log.error({ path: c.req.path, err: String(error) }, 'request failed');
    return c.json({ error: 'internal error' }, 500);
  });

  return app;
}
