import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as copy from '../../src/app/copy.js';
import { confirmVerification, setName, submitEmail } from '../../src/app/onboarding.js';
import { createRequest, respondToInvite } from '../../src/app/requests.js';
import { type ActivityId, categoryOf } from '../../src/domain/activities.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

/** 7pm the same evening; the test clock starts at 3pm. */
const TONIGHT = new Date(START.getTime() + 4 * HOUR);

describe('email verification at the first request or yes', () => {
  let app: TestApp;
  let phones = 0;

  beforeEach(async () => {
    app = await createTestApp();
    phones = 0;
  });
  afterEach(() => app.close());

  /** Someone who finished signup without ever giving an email. */
  const unverified = async (firstName: string, activities: ActivityId[]): Promise<User> => {
    const phone = `+1512666${String(++phones).padStart(4, '0')}`;
    const { user } = await app.deps.store.users.findOrCreateByPhone(phone, app.clock.now());
    await setName(app.deps, user, firstName);
    await app.deps.store.users.setInterests(user.id, {
      categories: activities.map(categoryOf),
      other: [],
    });
    return app.deps.store.users.update(user.id, { onboardingStep: 'active' });
  };
  const reload = async (user: User) => (await app.deps.store.users.findById(user.id))!;

  /** Sends the link to `address` and presses the button, then runs what it set off. */
  const verify = async (user: User, address: string) => {
    expect((await submitEmail(app.deps, await reload(user), address)).ok).toBe(true);
    await confirmVerification(app.deps, app.email.lastTokenFor(address)!);
    await app.worker.runUntilIdle();
  };

  const hoops = (who: User, overrides: Partial<Parameters<typeof createRequest>[2]> = {}) =>
    createRequest(app.deps, who, {
      activity: 'basketball',
      spots: 1,
      startsAt: TONIGHT,
      location: 'greg',
      ...overrides,
    });

  describe('a first request', () => {
    it('is held without inviting anyone, then filed the moment they verify', async () => {
      const jo = await unverified('Jo', ['basketball']);
      const sam = await app.onboardedUser('Sam', ['basketball']);

      expect(await hoops(jo)).toEqual({ ok: false, reason: 'verify_first' });
      await app.worker.runUntilIdle();
      expect(await app.deps.store.requests.listOpenByRequester(jo.id)).toHaveLength(0);
      expect(app.messaging.textsTo(sam.phone)).toHaveLength(0);

      await verify(jo, 'jo@utexas.edu');
      expect(await app.deps.store.requests.listOpenByRequester(jo.id)).toHaveLength(1);
      expect(app.messaging.lastTextTo(jo.phone)).toBe(
        'verified. asking around now for hoops at greg, 7pm tonight.',
      );
      expect(app.messaging.textsTo(sam.phone).join(' ')).toContain('Jo needs 1 more for hoops');
      expect((await reload(jo)).heldAction).toBeNull();
    });

    it('is checked again on verify, and they are told if it no longer works', async () => {
      const jo = await unverified('Jo', ['basketball']);
      await app.onboardedUser('Sam', ['basketball']);
      await hoops(jo, { startsAt: new Date(START.getTime() + HOUR) });

      app.clock.advance(2 * HOUR);
      await verify(jo, 'jo@utexas.edu');
      expect(await app.deps.store.requests.listOpenByRequester(jo.id)).toHaveLength(0);
      expect(app.messaging.lastTextTo(jo.phone)).toBe(copy.VERIFIED_REQUEST_FAILED);
    });

    it('is still screened before it is held', async () => {
      const jo = await unverified('Jo', ['basketball']);
      expect(await hoops(jo, { location: 'my apartment' })).toMatchObject({
        ok: false,
        reason: 'not_allowed',
      });
      expect((await reload(jo)).heldAction).toBeNull();
    });
  });

  describe('a first yes', () => {
    /** Kagan (verified) asks for one; Jo (unverified) and Sam are invited. */
    const kaganAsks = async () => {
      const kagan = await app.onboardedUser('Kagan', ['basketball']);
      const jo = await unverified('Jo', ['basketball']);
      const sam = await app.onboardedUser('Sam', ['basketball']);
      const result = await hoops(kagan);
      if (!result.ok) throw new Error(result.reason);
      await app.worker.runUntilIdle();
      return { kagan, jo, sam, requestId: result.requestId };
    };

    it('is held without taking a spot, and joins the chat the moment they verify', async () => {
      const { kagan, jo, requestId } = await kaganAsks();

      expect(await respondToInvite(app.deps, jo, requestId, true)).toEqual({
        ok: false,
        reason: 'verify_first',
      });
      await app.worker.runUntilIdle();
      expect(app.messaging.groups).toHaveLength(0);

      await verify(jo, 'jo@utexas.edu');
      expect(app.messaging.textsTo(jo.phone)).toContain(copy.VERIFIED_JOINING);
      expect(app.messaging.groups.at(-1)!.to).toEqual([kagan.phone, jo.phone]);
    });

    it('does not block a verified yes, and says so if the game filled meanwhile', async () => {
      const { jo, sam, requestId } = await kaganAsks();
      await respondToInvite(app.deps, jo, requestId, true);

      expect(await respondToInvite(app.deps, sam, requestId, true)).toMatchObject({
        ok: true,
        outcome: 'accepted',
      });
      await app.worker.runUntilIdle();

      await verify(jo, 'jo@utexas.edu');
      expect(app.messaging.lastTextTo(jo.phone)).toBe(copy.VERIFIED_GAME_GONE);
    });

    it('never needs verification to say no', async () => {
      const { jo, requestId } = await kaganAsks();
      expect(await respondToInvite(app.deps, jo, requestId, false)).toEqual({
        ok: true,
        outcome: 'declined',
      });
      expect((await reload(jo)).heldAction).toBeNull();
    });
  });

  it('never holds anything for someone already verified', async () => {
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    await app.onboardedUser('Sam', ['basketball']);
    expect((await hoops(kagan)).ok).toBe(true);
  });

  it('sends the plain invite to someone with no interests, and "try it" to someone with others', async () => {
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    const blank = await unverified('Blank', []);
    const runner = await unverified('Runner', ['food']);
    await hoops(kagan, { spots: 2 });
    await app.worker.runUntilIdle();
    await app.advance(10 * MINUTE);

    expect(app.messaging.lastTextTo(blank.phone)).toContain('you in?');
    expect(app.messaging.lastTextTo(blank.phone)).not.toContain('not on your list');
    expect(app.messaging.lastTextTo(runner.phone)).toContain('not on your list');
  });
});
