import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildState } from '../../src/app/agentContext.js';
import { confirmVerification, setName, submitEmail } from '../../src/app/onboarding.js';
import { createRequest, joinGame, respondToInvite } from '../../src/app/requests.js';
import { createToolExecutor } from '../../src/app/tools.js';
import { categoryOf } from '../../src/domain/activities.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

/** 7pm the same evening; the test clock starts at 3pm. */
const TONIGHT = new Date(START.getTime() + 4 * HOUR);
const TOMORROW = new Date(TONIGHT.getTime() + 24 * HOUR);

describe('joining a game that is already going', () => {
  let app: TestApp;
  let sam: User;
  let jo: User;

  beforeEach(async () => {
    app = await createTestApp();
    sam = await app.onboardedUser('Sam', ['basketball']);
    jo = await app.onboardedUser('Jo', ['basketball']);
  });
  afterEach(() => app.close());

  const hoops = async (who: User, overrides: Partial<Parameters<typeof createRequest>[2]> = {}) => {
    const result = await createRequest(app.deps, who, {
      activity: 'basketball',
      spots: 2,
      startsAt: TONIGHT,
      location: 'greg',
      ...overrides,
    });
    await app.worker.runUntilIdle();
    return result;
  };
  const filed = async (who: User, overrides: Parameters<typeof hoops>[1] = {}) => {
    const result = await hoops(who, overrides);
    if (!result.ok) throw new Error(result.reason);
    return result.requestId;
  };
  const openBy = async (who: User) => app.deps.store.requests.listOpenByRequester(who.id);

  describe('asking for the same thing', () => {
    it('offers the game already going instead of filing a second one', async () => {
      const samsGame = await filed(sam);
      const result = await hoops(jo, {
        startsAt: new Date(TONIGHT.getTime() + 2 * HOUR),
        location: 'rec',
      });
      expect(result).toMatchObject({
        ok: false,
        reason: 'similar_game_open',
        games: [{ request_id: samsGame, organizer: 'Sam', spots_left: 2, location: 'greg' }],
      });
      expect(await openBy(jo)).toHaveLength(0);
    });

    it('offers the earliest filed game first', async () => {
      const ana = await app.onboardedUser('Ana', ['basketball']);
      const first = await filed(ana, { startsAt: new Date(TONIGHT.getTime() + 2 * HOUR) });
      app.clock.advance(MINUTE);
      const second = await filed(sam, { fileAnyway: true });
      const result = await hoops(jo);
      expect(!result.ok && result.games?.map((g) => g.request_id)).toEqual([first, second]);
    });

    it('files as normal for a different activity, or a game on another day', async () => {
      await filed(sam);
      expect((await hoops(jo, { activity: 'volleyball' })).ok).toBe(true);
      expect((await hoops(jo, { startsAt: TOMORROW })).ok).toBe(true);
    });

    it('matches off-list activities by name', async () => {
      await filed(sam, { activity: 'other', customActivity: 'a jam session' });
      const same = await hoops(jo, { activity: 'other', customActivity: 'A Jam Session' });
      expect(same).toMatchObject({ ok: false, reason: 'similar_game_open' });
      const other = await hoops(jo, { activity: 'other', customActivity: 'a pottery class' });
      expect(other.ok).toBe(true);
    });

    it('does not offer a full game, their own, or one they are already in', async () => {
      const ana = await app.onboardedUser('Ana', ['basketball']);
      const samsGame = await filed(sam, { spots: 1 });
      await joinGame(app.deps, ana, samsGame);
      await app.worker.runUntilIdle();
      expect((await hoops(jo)).ok).toBe(true);
      // Ana is in Sam's (now full) game; Jo's is the one going.
      const result = await hoops(ana, { startsAt: new Date(TONIGHT.getTime() + HOUR) });
      expect(result).toMatchObject({ reason: 'similar_game_open', games: [{ organizer: 'Jo' }] });
    });

    it('does not offer a game the gender rule keeps them out of', async () => {
      const gwen = await app.onboardedUser('Gwen', ['basketball'], {
        gender: 'female',
        preference: 'same',
      });
      const gus = await app.onboardedUser('Gus', ['basketball'], {
        gender: 'male',
        preference: 'any',
      });
      await filed(gwen);
      // A girls-only game is not offered to a guy, and a mixed one not to Gwen.
      expect((await hoops(gus)).ok).toBe(true);
      expect((await hoops(gwen, { startsAt: new Date(TONIGHT.getTime() + HOUR) })).ok).toBe(true);
    });

    it('files their own when they want it anyway', async () => {
      await filed(sam);
      expect((await hoops(jo, { fileAnyway: true })).ok).toBe(true);
      expect(await openBy(jo)).toHaveLength(1);
    });
  });

  describe('join_game', () => {
    it('gives them a spot and starts the group chat with the organizer', async () => {
      const samsGame = await filed(sam);
      expect(await joinGame(app.deps, jo, samsGame)).toEqual({
        ok: true,
        outcome: 'accepted',
        groupChat: 'creating',
      });
      await app.worker.runUntilIdle();
      const group = app.messaging.groups.find((g) => g.id === `group:${samsGame}`);
      expect(group?.to.sort()).toEqual([sam.phone, jo.phone].sort());
    });

    it('does not count against their daily invites', async () => {
      const samsGame = await filed(sam, { spots: 3 });
      // Signed up after Sam's first wave, so this is a join, not a yes to an invite.
      const lee = await app.onboardedUser('Lee', ['basketball']);
      await joinGame(app.deps, lee, samsGame);
      await app.worker.runUntilIdle();
      expect((await app.deps.store.invites.find(samsGame, lee.id))?.selfJoined).toBe(true);

      const ana = await app.onboardedUser('Ana', ['basketball']);
      const anas = await createRequest(app.deps, ana, {
        activity: 'basketball',
        spots: 2,
        startsAt: TOMORROW,
        location: 'greg',
      });
      if (!anas.ok) throw new Error(anas.reason);
      const now = app.clock.now();
      const candidates = await app.deps.store.invites.findCandidates(
        anas.requestId,
        new Date(now.getTime() - 24 * HOUR),
        now,
      );
      expect(candidates.find((c) => c.userId === lee.id)).toMatchObject({
        invitesLast24h: 0,
        lastInvitedAt: null,
      });
    });

    it('answers an invite they already have instead of adding a second', async () => {
      const samsGame = await filed(sam);
      const invite = await app.deps.store.invites.find(samsGame, jo.id);
      expect(invite?.status).toBe('sent');
      const offered = await hoops(jo);
      expect(offered).toMatchObject({ games: [{ request_id: samsGame, already_invited: true }] });
      expect((await joinGame(app.deps, jo, samsGame)).ok).toBe(true);
      const invites = await app.deps.store.invites.listForRequest(samsGame);
      expect(invites.filter((i) => i.userId === jo.id)).toMatchObject([
        { status: 'accepted', selfJoined: false },
      ]);
    });

    it('says full when the last spot went first, and leaves no open invite behind', async () => {
      const ana = await app.onboardedUser('Ana', ['basketball']);
      const samsGame = await filed(sam, { spots: 1 });
      // Jo was invited in the first wave; take Jo out of the picture by declining.
      await respondToInvite(app.deps, jo, samsGame, false);
      await joinGame(app.deps, ana, samsGame);
      const late = await app.onboardedUser('Lee', ['basketball']);
      expect(await joinGame(app.deps, late, samsGame)).toEqual({ ok: false, reason: 'full' });
      expect(await app.deps.store.invites.listOpenForUser(late.id)).toHaveLength(0);
    });

    it('refuses their own game, a started one, and one the gender rule keeps them out of', async () => {
      const samsGame = await filed(sam);
      expect(await joinGame(app.deps, sam, samsGame)).toEqual({ ok: false, reason: 'own_game' });
      const gwen = await app.onboardedUser('Gwen', ['basketball'], {
        gender: 'female',
        preference: 'same',
      });
      expect(await joinGame(app.deps, gwen, samsGame)).toEqual({
        ok: false,
        reason: 'not_eligible',
      });
      app.clock.advance(5 * HOUR);
      expect(await joinGame(app.deps, jo, samsGame)).toMatchObject({ ok: false });
    });

    it('holds the join for someone unverified and carries it out when they verify', async () => {
      const samsGame = await filed(sam);
      const { user } = await app.deps.store.users.findOrCreateByPhone(
        '+15126660001',
        app.clock.now(),
      );
      await setName(app.deps, user, 'Kim');
      await app.deps.store.users.setInterests(user.id, {
        categories: [categoryOf('basketball')],
        other: [],
      });
      const kim = await app.deps.store.users.update(user.id, { onboardingStep: 'active' });

      expect(await joinGame(app.deps, kim, samsGame)).toEqual({
        ok: false,
        reason: 'verify_first',
      });
      expect((await app.deps.store.invites.find(samsGame, kim.id))?.status ?? null).not.toBe(
        'accepted',
      );

      await submitEmail(app.deps, kim, 'kim@utexas.edu');
      await confirmVerification(app.deps, app.email.lastTokenFor('kim@utexas.edu')!);
      await app.worker.runUntilIdle();
      expect((await app.deps.store.invites.find(samsGame, kim.id))?.status).toBe('accepted');
      expect(app.messaging.lastTextTo(kim.phone)).toContain("you're in");
    });
  });

  describe('the offer on later texts', () => {
    const offered = async (who: User) =>
      (await buildState(app.deps, (await app.deps.store.users.findById(who.id))!)).games_offered;

    it('is shown to the AI until they join, file their own, or an hour passes', async () => {
      const samsGame = await filed(sam);
      expect(await offered(jo)).toEqual([]);
      await hoops(jo);
      expect(await offered(jo)).toMatchObject([{ request_id: samsGame, organizer: 'Sam' }]);

      app.clock.advance(61 * MINUTE);
      expect(await offered(jo)).toEqual([]);

      await hoops(jo);
      await hoops(jo, { fileAnyway: true });
      expect(await offered(jo)).toEqual([]);
    });

    it('is cleared by joining', async () => {
      const samsGame = await filed(sam);
      await hoops(jo);
      await joinGame(app.deps, (await app.deps.store.users.findById(jo.id))!, samsGame);
      expect(await offered(jo)).toEqual([]);
    });
  });

  describe('through the tools', () => {
    const tool = (who: User, name: string, input: unknown) =>
      createToolExecutor(app.deps, who.id)(name, input);
    const ask = {
      activity: 'basketball',
      people_needed: 2,
      starts_at: '2026-10-12T21:00:00-05:00',
      location: 'rec',
    };

    it('tells the AI to offer the game, and file_anyway files their own', async () => {
      const samsGame = await filed(sam);
      const offered = (await tool(jo, 'create_request', ask)) as Record<string, unknown>;
      expect(offered).toMatchObject({ reason: 'similar_game_open' });
      expect(offered.instruction).toContain('join_game');

      expect(await tool(jo, 'join_game', { request_id: samsGame })).toMatchObject({
        ok: true,
        outcome: 'accepted',
      });
      expect(await tool(jo, 'create_request', { ...ask, file_anyway: true })).toMatchObject({
        ok: true,
      });
    });
  });
});
