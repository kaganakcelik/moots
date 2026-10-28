/**
 * The HTTP surface of the server.
 *
 *   GET  /verify/:token    the email verification page (does not verify)
 *   POST /verify/:token    the confirm button (verifies)
 *   GET  /health           liveness check for the host
 *   GET  /admin            the dashboard: users, conversations, requests, live
 *                          feed, flags (HTML; see dashboardPages.ts)
 *   GET  /admin/metrics    counts as JSON; /admin/flags is JSON unless a browser asks
 *   POST /admin/send       one text from moots to one existing user
 *   POST /admin/users/:id/restrict    pause a user for some days or until lifted
 *   POST /admin/users/:id/unrestrict  lift it (JSON, or a form on the user page)
 *
 * Everything under /admin needs ADMIN_TOKEN, as a bearer token (curl) or as
 * the password in the browser's login box (any username).
 *
 * Inbound texts do not come through HTTP: Photon delivers them over the SDK
 * stream that main.ts consumes. Handlers here do as little as possible:
 * authenticate, validate, hand off to a use case, and respond. No product
 * logic lives in this file.
 */
import { timingSafeEqual } from 'node:crypto';
import { type Context, Hono, type Next } from 'hono';
import { z } from 'zod';
import { restrictUser, sendAdminText, unrestrictUser } from '../app/admin.js';
import * as dashboard from '../app/dashboard.js';
import type { Deps } from '../app/deps.js';
import { checkVerificationLink, confirmVerification } from '../app/onboarding.js';
import * as pages from './dashboardPages.js';
import { confirmPage, problemPage, successPage } from './pages.js';

export interface HttpOptions {
  deps: Deps;
  /** Bearer token for /admin. When null the admin routes are disabled. */
  adminToken: string | null;
  /** Our number, for the "Back to iMessage" button. */
  smsNumber: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AdminSendBody = z.object({
  phone: z.string(),
  body: z.string(),
  /** Follow the text with a fresh signup interests poll. */
  interests_poll: z.boolean().optional(),
});
/** From curl as JSON, or from the user page's form, where every value is a string. */
const RestrictBody = z.object({
  days: z.union([z.literal('indefinite'), z.coerce.number().int()]),
  reason: z.string().default(''),
});

function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The admin token from a request: a bearer token from curl, or the password
 * from the browser's login box, which can only send basic auth.
 */
function givenToken(header: string | undefined): string {
  if (!header) return '';
  const [scheme, value = ''] = header.split(' ', 2);
  if (scheme?.toLowerCase() === 'bearer') return value.trim();
  if (scheme?.toLowerCase() === 'basic') {
    const decoded = Buffer.from(value, 'base64').toString('utf8');
    return decoded.slice(decoded.indexOf(':') + 1);
  }
  return '';
}

/**
 * Headers for every admin response. The pages show private conversations:
 * never cache them, index them or frame them, and allow no scripts at all.
 */
const ADMIN_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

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

  const requireAdmin = async (c: Context, next: Next) => {
    if (!options.adminToken) return c.notFound();
    for (const [name, value] of Object.entries(ADMIN_HEADERS)) c.header(name, value);
    if (!tokensMatch(givenToken(c.req.header('authorization')), options.adminToken)) {
      // Makes a browser show its login box; curl and scripts just see the 401.
      c.header('WWW-Authenticate', 'Basic realm="moots admin", charset="UTF-8"');
      return c.json({ error: 'unauthorized' }, 401);
    }
    // The browser resends the dashboard password with any form post to this
    // site, including one planted on another site. A post must come from the
    // dashboard itself; curl sends no Origin and is unaffected.
    const origin = c.req.header('origin');
    if (c.req.method === 'POST' && origin && origin !== new URL(deps.publicBaseUrl).origin) {
      return c.json({ error: 'cross-site request refused' }, 403);
    }
    await next();
  };
  app.use('/admin', requireAdmin);
  app.use('/admin/*', requireAdmin);

  const ctx = (): pages.PageContext => ({
    now: deps.clock.now(),
    timeZone: deps.settings.timeZone,
  });
  const wantsHtml = (c: Context) => c.req.header('accept')?.includes('text/html') ?? false;

  app.get('/admin', async (c) =>
    c.html(pages.overviewPage(await dashboard.getOverview(deps), ctx())),
  );
  app.get('/admin/users', async (c) => {
    const raw = c.req.query('step') ?? '';
    const step = dashboard.isOnboardingStep(raw) ? raw : null;
    return c.html(pages.usersPage(await dashboard.listUsers(deps, step), step, ctx()));
  });
  app.get('/admin/users/:id', async (c) => {
    const id = c.req.param('id');
    // Not a uuid means no such user; checking first keeps Postgres from erroring on the cast.
    const detail = UUID.test(id) ? await dashboard.getUserDetail(deps, id) : null;
    return detail ? c.html(pages.userPage(detail, ctx())) : c.html(pages.notFoundPage(), 404);
  });
  app.get('/admin/requests', async (c) =>
    c.html(pages.requestsPage(await dashboard.listRequests(deps), ctx())),
  );
  app.get('/admin/messages', async (c) =>
    c.html(pages.messagesPage(await dashboard.recentMessages(deps), ctx())),
  );

  app.get('/admin/metrics', async (c) => c.json(await deps.store.metrics()));
  app.get('/admin/flags', async (c) =>
    wantsHtml(c)
      ? c.html(pages.flagsPage(await dashboard.listFlagGroups(deps), ctx()))
      : c.json(await deps.store.flags.listOpen()),
  );

  app.post('/admin/send', async (c) => {
    const parsed = AdminSendBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, reason: 'invalid_body' }, 400);
    const result = await sendAdminText(deps, parsed.data.phone, parsed.data.body, {
      interestsPoll: parsed.data.interests_poll ?? false,
    });
    if (result.ok) {
      deps.log.info({ phone: parsed.data.phone }, 'admin text sent');
      return c.json(result);
    }
    const status = {
      invalid_body: 400,
      unknown_user: 404,
      opted_out: 409,
      not_awaiting_interests: 409,
    } as const;
    return c.json(result, status[result.reason]);
  });

  /** Reads a JSON body (curl) or a form post (the dashboard). */
  const readBody = async (c: Context): Promise<unknown> =>
    c.req.header('content-type')?.includes('application/json')
      ? c.req.json().catch(() => null)
      : c.req.parseBody();
  /** The dashboard goes back to the user's page; curl gets JSON. */
  const done = (c: Context, id: string, result: object) =>
    wantsHtml(c) ? c.redirect(`/admin/users/${id}`, 303) : c.json(result);

  app.post('/admin/users/:id/restrict', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return c.json({ ok: false, reason: 'unknown_user' }, 404);
    const parsed = RestrictBody.safeParse(await readBody(c));
    if (!parsed.success) return c.json({ ok: false, reason: 'invalid_duration' }, 400);
    const result = await restrictUser(deps, id, parsed.data);
    if (!result.ok) {
      return c.json(result, result.reason === 'unknown_user' ? 404 : 400);
    }
    return done(c, id, result);
  });

  app.post('/admin/users/:id/unrestrict', async (c) => {
    const id = c.req.param('id');
    const result = UUID.test(id)
      ? await unrestrictUser(deps, id)
      : ({ ok: false, reason: 'unknown_user' } as const);
    return result.ok ? done(c, id, result) : c.json(result, 404);
  });

  app.onError((error, c) => {
    deps.log.error({ path: c.req.path, err: String(error) }, 'request failed');
    return c.json({ error: 'internal error' }, 500);
  });

  return app;
}
