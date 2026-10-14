import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { submitEmail } from '../../src/app/onboarding.js';
import { createHttpApp } from '../../src/http/app.js';
import { createTestApp, MINUTE, type TestApp } from '../helpers.js';

const ADMIN = 'admin-token';
const PHONE = '+15125550100';

describe('http', () => {
  let app: TestApp;
  let http: Hono;

  beforeEach(async () => {
    app = await createTestApp();
    http = createHttpApp({
      deps: app.deps,
      adminToken: ADMIN,
      smsNumber: '+15125550000',
    });
  });
  afterEach(() => app.close());

  describe('verification pages', () => {
    const sendLink = async () => {
      const { user } = await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now());
      await submitEmail(app.deps, user, 'jane@utexas.edu');
      return app.email.lastTokenFor('jane@utexas.edu')!;
    };
    const isVerified = async () =>
      (await app.deps.store.users.findByPhone(PHONE))!.emailVerifiedAt !== null;

    it('shows a confirm button on GET without verifying', async () => {
      const token = await sendLink();
      const response = await http.request(`/verify/${token}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Verify my email');
      expect(await isVerified()).toBe(false);
    });

    it('verifies on POST and texts the interests question', async () => {
      const token = await sendLink();
      const response = await http.request(`/verify/${token}`, { method: 'POST' });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("you're verified");
      expect(await isVerified()).toBe(true);
      expect(app.messaging.lastTextTo(PHONE)).toContain('what are you down for?');
    });

    it('returns 404 for an unknown link and 410 for an expired one', async () => {
      expect((await http.request('/verify/nope')).status).toBe(404);
      const token = await sendLink();
      app.clock.advance(61 * MINUTE);
      expect((await http.request(`/verify/${token}`, { method: 'POST' })).status).toBe(410);
      expect(await isVerified()).toBe(false);
    });
  });

  describe('admin', () => {
    it('requires the bearer token', async () => {
      expect((await http.request('/admin/metrics')).status).toBe(401);
      const wrong = await http.request('/admin/metrics', {
        headers: { authorization: 'Bearer nope' },
      });
      expect(wrong.status).toBe(401);
    });

    it('returns metrics with the token', async () => {
      await app.onboardedUser('Kagan', ['basketball']);
      const response = await http.request('/admin/metrics', {
        headers: { authorization: `Bearer ${ADMIN}` },
      });
      expect(await response.json()).toMatchObject({
        users: { total: 1, verified: 1, onboarded: 1, optedOut: 0 },
      });
    });
  });
});
