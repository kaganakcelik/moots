import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { restrictUser, unrestrictUser } from '../../src/app/admin.js';
import * as copy from '../../src/app/copy.js';
import { createRequest, respondToInvite } from '../../src/app/requests.js';
import { TOOLS } from '../../src/agent/tools.js';
import type { User } from '../../src/domain/types.js';
import { createHttpApp } from '../../src/http/app.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

const TONIGHT = new Date(START.getTime() + 4 * HOUR);
const DAY = 24 * HOUR;
const ADMIN = 'admin-token';

describe('restricting a user (team only)', () => {
  let app: TestApp;
  let troll: User;
  let turns: number;

  beforeEach(async () => {
    app = await createTestApp();
    troll = await app.onboardedUser('Troll', ['basketball']);
    turns = 0;
    app.agent.script = () => {
      turns++;
      return Promise.resolve({ messages: ['ok'], followUpLevel: 0 });
    };
  });
  afterEach(() => app.close());

  const reload = async (user: User) => (await app.deps.store.users.findById(user.id))!;
  const hoops = (who: User, spots = 1) =>
    createRequest(app.deps, who, {
      activity: 'basketball',
      spots,
      startsAt: TONIGHT,
      location: 'greg',
    });

  it('answers their texts once, vaguely, then ignores them, with no AI', async () => {
    await restrictUser(app.deps, troll.id, { days: 7, reason: 'trolling' });
    await app.text(troll.phone, 'hey');
    await app.text(troll.phone, 'hello??');
    await app.text(troll.phone, 'need 2 for hoops');

    expect(turns).toBe(0);
    expect(app.messaging.textsTo(troll.phone)).toEqual([copy.RESTRICTED]);
  });

  it('still lets them opt out', async () => {
    await restrictUser(app.deps, troll.id, { days: 7, reason: '' });
    await app.text(troll.phone, 'STOP');
    expect((await reload(troll)).optedOutAt).not.toBeNull();
  });

  it('calls off the games they organized, telling whoever joined, and refuses new ones', async () => {
    const sam = await app.onboardedUser('Sam', ['basketball']);
    const result = await hoops(troll, 2);
    if (!result.ok) throw new Error(result.reason);
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, sam, result.requestId, true);
    await app.worker.runUntilIdle();

    expect(await restrictUser(app.deps, troll.id, { days: 1, reason: '' })).toMatchObject({
      ok: true,
      cancelledRequests: 1,
    });
    expect((await app.deps.store.requests.findById(result.requestId))!.status).toBe('cancelled');
    expect(app.messaging.groupMessages.map((m) => m.groupBody).join(' ')).toContain(
      'troll called off hoops',
    );

    expect(await hoops(await reload(troll))).toEqual({ ok: false, reason: 'restricted' });
  });

  it('leaves games they joined as a player alone', async () => {
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    const result = await hoops(kagan, 2);
    if (!result.ok) throw new Error(result.reason);
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, troll, result.requestId, true);
    await app.worker.runUntilIdle();

    await restrictUser(app.deps, troll.id, { days: 1, reason: '' });
    const invite = await app.deps.store.invites.find(result.requestId, troll.id);
    expect(invite!.status).toBe('accepted');
  });

  it('is never invited, and their unanswered invites close', async () => {
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    const first = await hoops(kagan);
    if (!first.ok) throw new Error(first.reason);
    await app.worker.runUntilIdle();
    expect((await app.deps.store.invites.find(first.requestId, troll.id))!.status).toBe('sent');

    await restrictUser(app.deps, troll.id, { days: 1, reason: '' });
    expect((await app.deps.store.invites.find(first.requestId, troll.id))!.status).toBe('missed');

    app.messaging.texts.length = 0;
    await hoops(kagan, 3).then(() => app.worker.runUntilIdle());
    await createRequest(app.deps, kagan, {
      activity: 'basketball',
      spots: 2,
      startsAt: new Date(TONIGHT.getTime() + 2 * HOUR),
      location: 'clark',
    });
    await app.worker.runUntilIdle();
    expect(app.messaging.textsTo(troll.phone)).toEqual([]);
  });

  it('ends by itself at the end time, and can be lifted early', async () => {
    await restrictUser(app.deps, troll.id, { days: 1, reason: '' });
    app.clock.advance(DAY + MINUTE);
    await app.text(troll.phone, 'hey');
    expect(turns).toBe(1);

    await restrictUser(app.deps, troll.id, { days: 'indefinite', reason: '' });
    await unrestrictUser(app.deps, troll.id);
    await app.text(troll.phone, 'hey again');
    expect(turns).toBe(2);
  });

  it('rejects a duration out of range', async () => {
    for (const days of [0, -1, 1.5, 366]) {
      expect(await restrictUser(app.deps, troll.id, { days, reason: '' })).toEqual({
        ok: false,
        reason: 'invalid_duration',
      });
    }
  });

  it('cannot be done by the AI: no tool touches it', () => {
    const names = Object.keys(TOOLS).join(' ');
    expect(names).not.toMatch(/restrict|ban|block|pause/);
  });

  describe('admin endpoints', () => {
    let http: Hono;
    beforeEach(() => {
      http = createHttpApp({ deps: app.deps, adminToken: ADMIN, smsNumber: null });
    });
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      http.request(path, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ADMIN}`,
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      });

    it('restricts and lifts with the token', async () => {
      const response = await post(`/admin/users/${troll.id}/restrict`, { days: 7, reason: 'x' });
      expect(response.status).toBe(200);
      expect((await reload(troll)).restrictedUntil).not.toBeNull();

      expect((await post(`/admin/users/${troll.id}/unrestrict`, {})).status).toBe(200);
      expect((await reload(troll)).restrictedUntil).toBeNull();
    });

    it('takes the dashboard form and goes back to the user page', async () => {
      const response = await http.request(`/admin/users/${troll.id}/restrict`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ADMIN}`,
          accept: 'text/html',
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://go.test',
        },
        body: 'days=indefinite&reason=trolling',
      });
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(`/admin/users/${troll.id}`);
      expect((await reload(troll)).restrictedReason).toBe('trolling');
    });

    it('needs the token, and refuses a post from another site', async () => {
      expect(
        (
          await post(
            `/admin/users/${troll.id}/restrict`,
            { days: 7 },
            { authorization: 'Bearer nope' },
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await post(
            `/admin/users/${troll.id}/restrict`,
            { days: 7 },
            { origin: 'https://evil.example' },
          )
        ).status,
      ).toBe(403);
      expect((await reload(troll)).restrictedUntil).toBeNull();
    });

    it('shows a restricted user as such on the dashboard', async () => {
      await restrictUser(app.deps, troll.id, { days: 7, reason: 'trolling' });
      const page = await (
        await http.request(`/admin/users/${troll.id}`, {
          headers: { authorization: `Bearer ${ADMIN}` },
        })
      ).text();
      expect(page).toContain('restricted');
      expect(page).toContain('Lift restriction');
    });
  });
});
