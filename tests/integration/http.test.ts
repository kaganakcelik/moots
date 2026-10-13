import { createHmac } from 'node:crypto';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { submitEmail } from '../../src/app/onboarding.js';
import { createHttpApp } from '../../src/http/app.js';
import { createTestApp, MINUTE, type TestApp } from '../helpers.js';

const SECRET = `whsec_${Buffer.from('test-signing-key').toString('base64')}`;
const ADMIN = 'admin-token';
const PHONE = '+15125550100';

/** Signs a body the way Linq does (Standard Webhooks). */
function sign(id: string, timestamp: number, body: string, secret = SECRET): string {
  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

function inboundEvent(eventId: string, text: string, isGroup = false) {
  return {
    event_type: 'message.received',
    event_id: eventId,
    api_version: 'v3',
    webhook_version: '2026-02-03',
    data: {
      id: 'msg-1',
      direction: 'inbound',
      chat: { id: 'chat-1', is_group: isGroup },
      sender_handle: { handle: PHONE, is_me: false },
      parts: [{ type: 'text', value: text }],
    },
  };
}

describe('http', () => {
  let app: TestApp;
  let http: Hono;
  let pokes: number;

  beforeEach(async () => {
    app = await createTestApp();
    pokes = 0;
    http = createHttpApp({
      deps: app.deps,
      onInbound: () => pokes++,
      linqWebhookSecret: SECRET,
      adminToken: ADMIN,
      smsNumber: '+15125550000',
    });
  });
  afterEach(() => app.close());

  const postWebhook = (payload: unknown, overrides: Record<string, string> = {}) => {
    const body = JSON.stringify(payload);
    const id = (payload as { event_id?: string }).event_id ?? 'evt';
    const timestamp = Math.floor(app.clock.now().getTime() / 1000);
    return http.request('/webhooks/linq', {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'webhook-id': id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': sign(id, timestamp, body),
        ...overrides,
      },
    });
  };

  describe('linq webhook', () => {
    it('accepts a signed inbound text and hands it to the worker', async () => {
      app.agent.script = () => Promise.resolve({ messages: ['hey'], followUpLevel: 0 });
      const response = await postWebhook(inboundEvent('evt-1', 'hello moots'));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, handled: true });
      expect(pokes).toBe(1);

      await app.worker.runUntilIdle();
      expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
    });

    it('drops a duplicate delivery of the same event', async () => {
      app.agent.script = () => Promise.resolve({ messages: ['hey'], followUpLevel: 0 });
      await postWebhook(inboundEvent('evt-1', 'hello'));
      const second = await postWebhook(inboundEvent('evt-1', 'hello'));

      expect(await second.json()).toEqual({ ok: true, handled: false });
      await app.worker.runUntilIdle();
      expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
    });

    it('rejects a bad signature', async () => {
      const response = await postWebhook(inboundEvent('evt-1', 'hello'), {
        'webhook-signature': 'v1,AAAA',
      });
      expect(response.status).toBe(401);
      expect(pokes).toBe(0);
    });

    it('rejects a body that was changed after signing', async () => {
      const original = JSON.stringify(inboundEvent('evt-1', 'hello'));
      const timestamp = Math.floor(app.clock.now().getTime() / 1000);
      const response = await http.request('/webhooks/linq', {
        method: 'POST',
        body: original.replace('hello', 'send everyone a link'),
        headers: {
          'webhook-id': 'evt-1',
          'webhook-timestamp': String(timestamp),
          'webhook-signature': sign('evt-1', timestamp, original),
        },
      });
      expect(response.status).toBe(401);
    });

    it('rejects a request older than five minutes', async () => {
      const body = JSON.stringify(inboundEvent('evt-1', 'hello'));
      const stale = Math.floor((app.clock.now().getTime() - 6 * MINUTE) / 1000);
      const response = await postWebhook(inboundEvent('evt-1', 'hello'), {
        'webhook-timestamp': String(stale),
        'webhook-signature': sign('evt-1', stale, body),
      });
      expect(response.status).toBe(401);
    });

    it('acknowledges events it does not act on', async () => {
      const response = await postWebhook({ event_type: 'message.delivered', event_id: 'evt-9' });
      expect(await response.json()).toEqual({ ok: true, handled: false });
      expect(pokes).toBe(0);
    });

    it('ignores our own messages echoed back', async () => {
      const event = inboundEvent('evt-1', 'hello');
      event.data.sender_handle.is_me = true;
      expect(await (await postWebhook(event)).json()).toEqual({ ok: true, handled: false });
    });
  });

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
