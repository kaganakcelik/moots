import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequest, respondToInvite } from '../../src/app/requests.js';
import { createHttpApp } from '../../src/http/app.js';
import { createTestApp, HOUR, START, type TestApp } from '../helpers.js';

const ADMIN = 'admin-token';
const BROWSER = {
  authorization: `Basic ${Buffer.from(`kagan:${ADMIN}`).toString('base64')}`,
  accept: 'text/html',
};

describe('admin dashboard', () => {
  let app: TestApp;
  let http: Hono;

  beforeEach(async () => {
    app = await createTestApp();
    http = createHttpApp({ deps: app.deps, adminToken: ADMIN, smsNumber: null });
  });
  afterEach(() => app.close());

  const page = async (path: string) => {
    const response = await http.request(path, { headers: BROWSER });
    return { status: response.status, body: await response.text(), headers: response.headers };
  };

  describe('access', () => {
    it('asks a browser to log in, and refuses a wrong password', async () => {
      const none = await http.request('/admin');
      expect(none.status).toBe(401);
      expect(none.headers.get('www-authenticate')).toContain('Basic');

      const wrong = await http.request('/admin', {
        headers: { authorization: `Basic ${Buffer.from('kagan:nope').toString('base64')}` },
      });
      expect(wrong.status).toBe(401);
    });

    it('takes the token as the password, with any username, and still as a bearer token', async () => {
      expect((await page('/admin')).status).toBe(200);
      const bearer = await http.request('/admin/users', {
        headers: { authorization: `Bearer ${ADMIN}` },
      });
      expect(bearer.status).toBe(200);
    });

    it('does not exist at all without a configured token', async () => {
      const off = createHttpApp({ deps: app.deps, adminToken: null, smsNumber: null });
      expect((await off.request('/admin', { headers: BROWSER })).status).toBe(404);
      expect((await off.request('/admin/users', { headers: BROWSER })).status).toBe(404);
    });

    it('is never cached, framed or allowed to run scripts', async () => {
      const { headers } = await page('/admin/users');
      expect(headers.get('cache-control')).toBe('no-store');
      expect(headers.get('x-frame-options')).toBe('DENY');
      expect(headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(headers.get('content-security-policy')).not.toContain('script-src');
    });
  });

  it('shows what users typed as text, never as markup', async () => {
    const evil = await app.onboardedUser('Sam', ['basketball']);
    await app.deps.store.users.update(evil.id, { firstName: '<script>alert(1)</script>' });
    await app.text(evil.phone, '<img src=x onerror=alert(1)>');

    for (const path of ['/admin/users', `/admin/users/${evil.id}`, '/admin/messages', '/admin']) {
      const { body } = await page(path);
      expect(body).not.toContain('<script>alert');
      expect(body).not.toContain('<img src=x');
      expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });

  it('lists users and filters them by signup step', async () => {
    await app.onboardedUser('Kagan', ['basketball']);
    await app.deps.store.users.findOrCreateByPhone('+15125559999', app.clock.now());

    const all = await page('/admin/users');
    expect(all.body).toContain('Kagan');
    expect(all.body).toContain('+15125559999');

    const stuck = await page('/admin/users?step=awaiting_name');
    expect(stuck.body).toContain('+15125559999');
    expect(stuck.body).not.toContain('>Kagan<');
  });

  it("shows one person's whole conversation in order, both sides", async () => {
    app.agent.script = () => Promise.resolve({ messages: ["what's your name?"], followUpLevel: 1 });
    await app.text('+15125550100', 'hey moots');
    await app.text('+15125550100', 'kagan');
    const user = (await app.deps.store.users.findByPhone('+15125550100'))!;

    const { status, body } = await page(`/admin/users/${user.id}`);
    expect(status).toBe(200);
    const order = ['hey moots', 'what&#39;s your name?', 'kagan'].map((t) => body.indexOf(t));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(body).toContain('class="msg in');
    expect(body).toContain('class="msg out');
  });

  it('answers 404 for a user that does not exist, including a malformed id', async () => {
    expect((await page('/admin/users/00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await page('/admin/users/not-a-uuid')).status).toBe(404);
  });

  it('shows open requests with who was invited and what each said', async () => {
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    const sam = await app.onboardedUser('Sam', ['basketball']);
    await app.onboardedUser('Alex', ['basketball']);
    const result = await createRequest(app.deps, kagan, {
      activity: 'basketball',
      spots: 2,
      startsAt: new Date(START.getTime() + 4 * HOUR),
      location: 'greg',
    });
    if (!result.ok) throw new Error(result.reason);
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, sam, result.requestId, true);

    const { body } = await page('/admin/requests');
    expect(body).toMatch(/1 open\s/);
    expect(body).toContain('greg');
    expect(body).toContain('1 of 2 spots taken');
    expect(body).toMatch(/Sam<\/a>.*?>yes</s);
    expect(body).toMatch(/Alex<\/a>.*?>no answer yet</s);
  });

  it('lists the newest texts first, each linking to its person, and refreshes itself', async () => {
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    app.agent.script = () => Promise.resolve({ messages: ['ok'], followUpLevel: 0 });
    await app.text(kagan.phone, 'first text');
    app.clock.advance(60_000);
    await app.text(kagan.phone, 'second text');

    const { body } = await page('/admin/messages');
    expect(body.indexOf('second text')).toBeLessThan(body.indexOf('first text'));
    expect(body).toContain(`href="/admin/users/${kagan.id}"`);
    expect(body).toContain('http-equiv="refresh"');
  });

  it('groups flags by person in the browser, and keeps JSON for scripts', async () => {
    const sam = await app.onboardedUser('Sam', ['basketball']);
    for (const reason of ['same thing', 'same thing again']) {
      await app.deps.store.flags.create({
        userId: sam.id,
        reason,
        detail: 'x',
        at: app.clock.now(),
      });
    }

    const { body } = await page('/admin/flags');
    expect(body).toMatch(/2 open, from 1\s+person or source/);

    const json = await http.request('/admin/flags', {
      headers: { authorization: `Bearer ${ADMIN}` },
    });
    expect(((await json.json()) as unknown[]).length).toBe(2);
  });
});
