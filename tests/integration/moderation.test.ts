import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setName, updateProfile } from '../../src/app/onboarding.js';
import { createRequest, respondToInvite } from '../../src/app/requests.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

const TONIGHT = new Date(START.getTime() + 4 * HOUR);

describe('what other students can be sent', () => {
  let app: TestApp;
  let kagan: User;
  beforeEach(async () => {
    app = await createTestApp();
    kagan = await app.onboardedUser('Kagan', ['basketball']);
  });
  afterEach(() => app.close());

  const flags = async () => app.deps.store.flags.listOpen();

  describe('names', () => {
    it('saves an ordinary name after the AI check', async () => {
      const { user } = await app.deps.store.users.findOrCreateByPhone(
        '+15125550999',
        app.clock.now(),
      );
      expect(await setName(app.deps, user, 'dick')).toEqual({ ok: true, firstName: 'Dick' });
      expect(app.moderator.checked.at(-1)!.fields).toEqual([
        { field: 'first_name', value: 'dick' },
      ]);
    });

    it('refuses a slur without asking the AI, and flags it', async () => {
      const { user } = await app.deps.store.users.findOrCreateByPhone(
        '+15125550999',
        app.clock.now(),
      );
      const asked = app.moderator.checked.length;
      expect(await setName(app.deps, user, 'f4ggot')).toEqual({ ok: false, reason: 'not_allowed' });
      expect(app.moderator.checked.length).toBe(asked);
      expect((await app.deps.store.users.findById(user.id))!.firstName).toBeNull();
      expect(await flags()).toHaveLength(1);
    });
  });

  describe('name changes after signup', () => {
    const reload = async () => (kagan = (await app.deps.store.users.findById(kagan.id))!);

    it('refuses a sound-alike slur by code alone, even when the AI would allow it', async () => {
      expect(await updateProfile(app.deps, kagan, { firstName: 'Negus' })).toEqual({
        ok: false,
        reason: 'not_allowed',
      });
      expect((await reload()).firstName).toBe('Kagan');
    });

    it('allows one change a week', async () => {
      expect(await updateProfile(app.deps, kagan, { firstName: 'Kagz' })).toEqual({ ok: true });
      expect(await setName(app.deps, await reload(), 'Gabe')).toEqual({
        ok: false,
        reason: 'name_change_too_soon',
      });
      expect((await reload()).firstName).toBe('Kagz');

      app.clock.advance(7 * 24 * HOUR + MINUTE);
      expect(await setName(app.deps, await reload(), 'Gabe')).toEqual({
        ok: true,
        firstName: 'Gabe',
      });
    });

    it('does not count giving the same name again', async () => {
      await updateProfile(app.deps, kagan, { firstName: 'Kagz' });
      expect(await updateProfile(app.deps, await reload(), { firstName: 'kagz' })).toEqual({
        ok: true,
      });
    });

    it('never limits changes during signup', async () => {
      const { user } = await app.deps.store.users.findOrCreateByPhone(
        '+15125550999',
        app.clock.now(),
      );
      let current = user;
      for (const name of ['jon', 'john', 'johnny']) {
        expect((await setName(app.deps, current, name)).ok).toBe(true);
        current = (await app.deps.store.users.findById(user.id))!;
      }
      expect(current.firstName).toBe('Johnny');
    });
  });

  describe('requests', () => {
    const hoops = (overrides: Partial<Parameters<typeof createRequest>[2]> = {}) =>
      createRequest(app.deps, kagan, {
        activity: 'basketball',
        spots: 1,
        startsAt: TONIGHT,
        location: 'greg',
        ...overrides,
      });

    it('refuses a home as the location, before any invite goes out', async () => {
      await app.onboardedUser('Sam', ['basketball']);
      expect(await hoops({ location: 'my apartment' })).toEqual({
        ok: false,
        reason: 'not_allowed',
        field: 'location',
        problem: 'private_place',
      });
      await app.worker.runUntilIdle();
      expect(app.messaging.texts).toHaveLength(0);
      expect(await app.deps.store.requests.listOpenByRequester(kagan.id)).toHaveLength(0);
      expect((await flags())[0]!.reason).toBe('private location blocked');
    });

    it('allows a dorm common area', async () => {
      expect(await hoops({ location: 'jester lounge' })).toMatchObject({ ok: true });
    });

    it('refuses what the AI check rejects, and flags it', async () => {
      app.moderator.respond = () =>
        Promise.resolve({
          allowed: false,
          field: 'note',
          problem: 'inappropriate',
          reason: 'innuendo',
        });
      expect(await hoops({ note: 'netflix and chill after ;)' })).toMatchObject({
        ok: false,
        reason: 'not_allowed',
        field: 'note',
        problem: 'inappropriate',
      });
      expect(await app.deps.store.requests.listOpenByRequester(kagan.id)).toHaveLength(0);
      expect((await flags())[0]!.detail).toContain('netflix and chill');
    });

    it('holds the request when the AI check cannot run', async () => {
      app.moderator.respond = () => Promise.reject(new Error('timeout'));
      expect(await hoops()).toEqual({ ok: false, reason: 'check_unavailable' });
      expect(await app.deps.store.requests.listOpenByRequester(kagan.id)).toHaveLength(0);
    });
  });

  describe('off-list activities', () => {
    const jam = (custom: string | null = 'a jam session', startsAt = TONIGHT) =>
      createRequest(app.deps, kagan, {
        activity: 'other',
        customActivity: custom,
        spots: 1,
        startsAt,
        location: 'the music building',
      });

    it('needs a name for what it is', async () => {
      expect(await jam(null)).toEqual({ ok: false, reason: 'missing_custom_activity' });
    });

    it('asks people whose typed interests fit first, then everyone else', async () => {
      const guitarist = await app.onboardedUser('Gus', ['gym']);
      await app.deps.store.users.setInterests(guitarist.id, {
        categories: ['sports'],
        other: ['guitar'],
      });
      const runner = await app.onboardedUser('Rae', ['running']);
      app.moderator.respond = (input) =>
        Promise.resolve({
          allowed: true,
          matchingInterests: (input.interestLabels ?? []).filter((l) => l === 'guitar'),
        });

      expect(await jam()).toMatchObject({ ok: true, interestedPeople: 1 });
      await app.worker.runUntilIdle();
      expect(app.messaging.lastTextTo(guitarist.phone)).toBe(
        "Kagan needs 1 more for a jam session at the music building, 7pm tonight. you in? (if yes i'll put you in a group chat, so they'll see your number)",
      );
      expect(app.messaging.textsTo(runner.phone)).toHaveLength(0);

      await app.advance(10 * MINUTE);
      expect(app.messaging.lastTextTo(runner.phone)).toContain(
        "a jam session at the music building, 7pm tonight. it's not on your list, but would you be down to try it?",
      );
    });

    it('saves it as a typed interest for someone who says yes to trying it', async () => {
      const runner = await app.onboardedUser('Rae', ['running']);
      const result = await jam();
      if (!result.ok) throw new Error(result.reason);
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, runner, result.requestId, true);
      expect((await app.deps.store.users.getInterests(runner.id)).other).toEqual(['a jam session']);
    });

    it('treats the same off-list activity as a repeat, and a different one as new', async () => {
      await app.onboardedUser('Rae', ['running']);
      expect(await jam()).toMatchObject({ ok: true });
      expect(await jam('A Jam Session')).toMatchObject({ reason: 'duplicate_request' });
      expect(await jam('a pottery class')).toMatchObject({ ok: true });
    });
  });
});
