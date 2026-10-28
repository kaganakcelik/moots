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

    it('verifies on POST and texts them', async () => {
      const token = await sendLink();
      const response = await http.request(`/verify/${token}`, { method: 'POST' });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("you're verified");
      expect(await isVerified()).toBe(true);
      expect(app.messaging.lastTextTo(PHONE)).toBe("verified, you're all set.");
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

    describe('send', () => {
      const send = (payload: unknown, token = ADMIN) =>
        http.request('/admin/send', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
      const NOTE = 'hey david, did the email come through?';

      it('texts an existing user, keeps it in their history and never nudges', async () => {
        const { user } = await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now());
        const response = await send({ phone: PHONE, body: `  ${NOTE} ` });
        expect(response.status).toBe(200);
        expect(app.messaging.textsTo(PHONE)).toEqual([NOTE]);
        expect(await app.deps.store.messages.latest(user.id)).toMatchObject({
          kind: 'admin',
          body: NOTE,
          followUpLevel: 0,
        });

        await app.advance(12 * 60 * MINUTE);
        expect(app.messaging.textsTo(PHONE)).toEqual([NOTE]);
      });

      it('can follow the text with a fresh interests poll, for someone on that step', async () => {
        const { user } = await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now());
        await app.deps.store.users.update(user.id, {
          onboardingStep: 'awaiting_interests',
          interestsPollId: 'old-poll',
          pollChoices: ['sports'],
        });
        const response = await send({ phone: PHONE, body: NOTE, interests_poll: true });
        expect(response.status).toBe(200);
        expect(app.messaging.textsTo(PHONE)).toEqual([NOTE]);
        const poll = app.messaging.polls.filter((p) => p.to === PHONE);
        expect(poll).toHaveLength(1);
        const after = (await app.deps.store.users.findById(user.id))!;
        expect(after.interestsPollId).toBe(poll[0]!.id);
        expect(after.pollChoices).toEqual([]);

        // Neither the text nor the poll is nudged.
        await app.advance(12 * 60 * MINUTE);
        expect(app.messaging.textsTo(PHONE)).toEqual([NOTE]);
        expect(app.messaging.polls).toHaveLength(1);
      });

      it('refuses the poll for someone not on the interests step, sending nothing', async () => {
        await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now());
        const response = await send({ phone: PHONE, body: NOTE, interests_poll: true });
        expect(response.status).toBe(409);
        expect(app.messaging.texts).toHaveLength(0);
        expect(app.messaging.polls).toHaveLength(0);
      });

      it('needs the token', async () => {
        await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now());
        expect((await send({ phone: PHONE, body: NOTE }, 'nope')).status).toBe(401);
        expect(app.messaging.texts).toHaveLength(0);
      });

      it('refuses an unknown number without creating anyone', async () => {
        expect((await send({ phone: PHONE, body: NOTE })).status).toBe(404);
        expect(await app.deps.store.users.findByPhone(PHONE)).toBeNull();
        expect(app.messaging.texts).toHaveLength(0);
      });

      it('never texts someone who opted out', async () => {
        const { user } = await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now());
        await app.deps.store.users.update(user.id, { optedOutAt: app.clock.now() });
        expect((await send({ phone: PHONE, body: NOTE })).status).toBe(409);
        expect(app.messaging.texts).toHaveLength(0);
      });

      it('rejects a missing, empty or overlong body', async () => {
        await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now());
        expect((await send({ phone: PHONE })).status).toBe(400);
        expect((await send({ phone: PHONE, body: '   ' })).status).toBe(400);
        expect((await send({ phone: PHONE, body: 'x'.repeat(501) })).status).toBe(400);
        expect(app.messaging.texts).toHaveLength(0);
      });
    });
  });
});
