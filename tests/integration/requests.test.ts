import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  answerCheckin,
  cancelRequest,
  createRequest,
  respondToInvite,
} from '../../src/app/requests.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

/** 7pm the same evening; the test clock starts at 3pm. */
const TONIGHT = new Date(START.getTime() + 4 * HOUR);

describe('requests', () => {
  let app: TestApp;
  let kagan: User;
  beforeEach(async () => {
    app = await createTestApp();
    kagan = await app.onboardedUser('Kagan', ['basketball']);
  });
  afterEach(() => app.close());

  const NAMES = [
    'Sam',
    'Alex',
    'Jo',
    'Max',
    'Eli',
    'Ava',
    'Leo',
    'Zoe',
    'Ian',
    'Uma',
    'Raj',
    'Kai',
  ];
  const hoopers = (n: number) =>
    Promise.all(NAMES.slice(0, n).map((name) => app.onboardedUser(name, ['basketball'])));

  const hoopRequest = (spots: number, startsAt = TONIGHT) =>
    createRequest(app.deps, kagan, { activity: 'basketball', spots, startsAt, location: 'greg' });

  const idOf = (result: Awaited<ReturnType<typeof createRequest>>) => {
    if (!result.ok) throw new Error(`request not created: ${result.reason}`);
    return result.requestId;
  };

  const invited = () => [...new Set(app.messaging.texts.map((t) => t.to))];

  it('runs the full loop: request, invites, yeses, group chat, check-in', async () => {
    const [sam, alex, jo] = await hoopers(3);
    const requestId = idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();

    // All three get the same one-to-one invite, naming Kagan by first name only.
    expect(invited().sort()).toEqual([sam!.phone, alex!.phone, jo!.phone].sort());
    expect(app.messaging.lastTextTo(sam!.phone)).toBe(
      "Kagan needs 2 for hoops at greg, 7pm tonight. you in? (if yes i'll put you in a group chat, so they'll see your number)",
    );

    // First yes: a spot, and the requester hears about it.
    expect(await respondToInvite(app.deps, sam!, requestId, true)).toMatchObject({
      outcome: 'accepted',
      groupChat: 'when_spots_fill_or_time_is_up',
    });
    expect(app.messaging.lastTextTo(kagan.phone)).toBe("sam's in for hoops. 1 more to go.");
    expect(app.messaging.groups).toHaveLength(0);

    // Second yes fills it and the group chat is created.
    expect(await respondToInvite(app.deps, alex!, requestId, true)).toMatchObject({
      outcome: 'accepted',
      groupChat: 'being_created',
    });
    await app.worker.runUntilIdle();
    expect(app.messaging.groups).toHaveLength(1);
    // The requester comes first; the order of the others is not significant.
    expect(app.messaging.groups[0]!.to[0]).toBe(kagan.phone);
    expect([...app.messaging.groups[0]!.to].sort()).toEqual(
      [kagan.phone, sam!.phone, alex!.phone].sort(),
    );
    // Plain text only: a link in a new chat's first message hurts deliverability.
    expect(app.messaging.groups[0]!.body).not.toMatch(/https?:/);
    expect((await app.deps.store.requests.findById(requestId))!.status).toBe('filled');

    // A yes after it filled is turned away.
    expect(await respondToInvite(app.deps, jo!, requestId, true)).toEqual({
      ok: false,
      reason: 'closed',
    });

    // Two hours after the start, everyone in the group is asked if it happened.
    await app.advance(6 * HOUR + MINUTE);
    for (const member of [kagan, sam!, alex!]) {
      expect(app.messaging.lastTextTo(member.phone)).toContain('end up happening?');
    }
    expect(app.messaging.lastTextTo(jo!.phone)).not.toContain('end up happening?');

    expect(await answerCheckin(app.deps, sam!, requestId, true)).toEqual({ ok: true });
    expect((await app.deps.store.metrics()).checkins).toEqual({
      asked: 3,
      answered: 1,
      attended: 1,
    });
  });

  it('invites 5 at a time, 10 minutes apart', async () => {
    await hoopers(12);
    idOf(await hoopRequest(2));

    await app.worker.runUntilIdle();
    expect(invited()).toHaveLength(5);

    await app.advance(9 * MINUTE);
    expect(invited()).toHaveLength(5);

    await app.advance(MINUTE);
    expect(invited()).toHaveLength(10);

    await app.advance(10 * MINUTE);
    expect(invited()).toHaveLength(12);
  });

  it('stops inviting once the request fills', async () => {
    const people = await hoopers(12);
    const requestId = idOf(await hoopRequest(1));
    await app.worker.runUntilIdle();

    const first = people.find((p) => invited().includes(p.phone))!;
    await respondToInvite(app.deps, first, requestId, true);
    await app.advance(30 * MINUTE);

    expect(invited().filter((phone) => phone !== kagan.phone)).toHaveLength(5);
  });

  it('gives the last spot to only one of two simultaneous yeses', async () => {
    const [sam, alex] = await hoopers(2);
    const requestId = idOf(await hoopRequest(1));
    await app.worker.runUntilIdle();

    const results = await Promise.all([
      respondToInvite(app.deps, sam!, requestId, true),
      respondToInvite(app.deps, alex!, requestId, true),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toHaveLength(1);
  });

  it('never invites someone more than twice in a day', async () => {
    const [sam] = await hoopers(1);
    const jo = await app.onboardedUser('Jordan', ['basketball']);

    // Three different people each ask for hoops; Sam is eligible for all three.
    for (const requester of [kagan, jo, await app.onboardedUser('Mia', ['basketball'])]) {
      await createRequest(app.deps, requester, {
        activity: 'basketball',
        spots: 3,
        startsAt: TONIGHT,
        location: 'greg',
      });
      await app.worker.runUntilIdle();
    }
    const invitesToSam = app.messaging.textsTo(sam!.phone).filter((t) => t.includes('you in?'));
    expect(invitesToSam).toHaveLength(2);
  });

  it('asks people who listed the activity first, and never the requester', async () => {
    const runner = await app.onboardedUser('Runner', ['running']);
    const [sam] = await hoopers(1);
    const result = await hoopRequest(2);
    expect(result).toMatchObject({ eligiblePeople: 2, interestedPeople: 1 });
    await app.worker.runUntilIdle();

    // Wave 1 is the match alone, with the usual invite.
    expect(invited()).toEqual([sam!.phone]);
    expect(app.messaging.lastTextTo(sam!.phone)).toContain('you in?');
    expect(app.messaging.textsTo(kagan.phone)).toHaveLength(0);

    // Matches have run out, so wave 2 asks everyone else whether they would try it.
    await app.advance(10 * MINUTE);
    expect(app.messaging.lastTextTo(runner.phone)).toContain(
      "it's not on your list, but would you be down to try it?",
    );
  });

  it('goes straight to everyone else when nobody listed the activity', async () => {
    const [runner, lifter] = await Promise.all([
      app.onboardedUser('Runner', ['running']),
      app.onboardedUser('Lifter', ['gym']),
    ]);
    const result = await createRequest(app.deps, kagan, {
      activity: 'pickleball',
      spots: 2,
      startsAt: TONIGHT,
      location: 'whitaker',
    });
    expect(result).toMatchObject({ ok: true, eligiblePeople: 2, interestedPeople: 0 });
    await app.worker.runUntilIdle();

    for (const person of [runner, lifter]) {
      expect(app.messaging.lastTextTo(person.phone)).toContain('would you be down to try it?');
    }
  });

  it('adds the activity to the interests of someone who says yes to trying it', async () => {
    const [runner, lifter] = await Promise.all([
      app.onboardedUser('Runner', ['running']),
      app.onboardedUser('Lifter', ['gym']),
    ]);
    const requestId = idOf(
      await createRequest(app.deps, kagan, {
        activity: 'pickleball',
        spots: 2,
        startsAt: TONIGHT,
        location: 'whitaker',
      }),
    );
    await app.worker.runUntilIdle();

    expect(await respondToInvite(app.deps, runner, requestId, true)).toMatchObject({
      outcome: 'accepted',
    });
    expect(await respondToInvite(app.deps, lifter, requestId, false)).toMatchObject({
      outcome: 'declined',
    });
    expect((await app.deps.store.users.getInterests(runner.id)).activities).toEqual([
      'running',
      'pickleball',
    ]);
    expect((await app.deps.store.users.getInterests(lifter.id)).activities).toEqual(['gym']);
  });

  it('does not invite people who opted out', async () => {
    const [sam, alex] = await hoopers(2);
    await app.text(sam!.phone, 'STOP');
    app.messaging.texts.length = 0;

    idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();
    expect(invited()).toEqual([alex!.phone]);
  });

  it('closes on the spot and says so when nobody is eligible', async () => {
    const result = await hoopRequest(2);
    expect(result).toMatchObject({ ok: true, eligiblePeople: 0, status: 'unfilled' });
    await app.worker.runUntilIdle();
    expect(app.messaging.texts).toHaveLength(0);
  });

  it('tells the requester when time runs out with no takers', async () => {
    await hoopers(2);
    const requestId = idOf(await hoopRequest(2));
    await app.advance(4 * HOUR);

    expect((await app.deps.store.requests.findById(requestId))!.status).toBe('unfilled');
    expect(app.messaging.lastTextTo(kagan.phone)).toContain('no takers for hoops');
    expect(app.messaging.groups).toHaveLength(0);
  });

  it('makes a smaller group when only some spots fill', async () => {
    const [sam] = await hoopers(2);
    const requestId = idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, sam!, requestId, true);

    // Everyone has been asked, so it settles 15 minutes after the last wave
    // rather than making the requester wait for the start time.
    await app.advance(10 * MINUTE);
    await app.advance(15 * MINUTE);
    expect((await app.deps.store.requests.findById(requestId))!.status).toBe('partial');
    expect(app.messaging.groups[0]!.to).toEqual([kagan.phone, sam!.phone]);
  });

  it('holds invites overnight and sends them in the morning', async () => {
    await hoopers(2);
    // 11:30pm Monday, asking for 10am Tuesday.
    app.clock.set(new Date('2026-10-13T04:30:00Z'));
    idOf(await hoopRequest(1, new Date('2026-10-13T15:00:00Z')));

    await app.worker.runUntilIdle();
    expect(app.messaging.texts).toHaveLength(0);

    app.clock.set(new Date('2026-10-13T13:00:00Z')); // 8am
    await app.worker.runUntilIdle();
    expect(invited()).toHaveLength(2);
  });

  it('says when invites are being held for the morning', async () => {
    await hoopers(2);
    app.clock.set(new Date('2026-10-13T06:00:00Z')); // 1am Tuesday
    const result = await hoopRequest(1, new Date('2026-10-13T15:00:00Z')); // 10am
    expect(result).toMatchObject({ ok: true, status: 'open', invitesHeldUntil: '8am today' });
  });

  it('refuses a late-night request that would start before anyone could be asked', async () => {
    await hoopers(2);
    app.clock.set(new Date('2026-10-13T06:00:00Z')); // 1am Tuesday
    expect(await hoopRequest(1, new Date('2026-10-13T06:30:00Z'))).toEqual({
      ok: false,
      reason: 'starts_before_quiet_hours_end',
    });
    await app.advance(10 * HOUR);
    expect(app.messaging.texts).toHaveLength(0);
  });

  it('reports no hold during the day', async () => {
    await hoopers(1);
    expect(await hoopRequest(1)).toMatchObject({ ok: true, invitesHeldUntil: null });
  });

  it('tells people who said yes when the requester cancels', async () => {
    const [sam, alex] = await hoopers(2);
    const requestId = idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, sam!, requestId, true);

    expect(await cancelRequest(app.deps, kagan, requestId)).toEqual({ ok: true });
    expect(app.messaging.lastTextTo(sam!.phone)).toBe(
      'heads up, kagan called off hoops 7pm tonight.',
    );
    expect(app.messaging.lastTextTo(alex!.phone)).toContain('you in?');

    expect(await cancelRequest(app.deps, kagan, requestId)).toEqual({
      ok: false,
      reason: 'already_closed',
    });
    expect(await cancelRequest(app.deps, sam!, requestId)).toEqual({
      ok: false,
      reason: 'not_yours',
    });
  });

  it('rejects requests that are in the past, too far out, or from someone not onboarded', async () => {
    expect(await hoopRequest(2, new Date(START.getTime() - HOUR))).toEqual({
      ok: false,
      reason: 'in_the_past',
    });
    expect(await hoopRequest(2, new Date(START.getTime() + 8 * 24 * HOUR))).toEqual({
      ok: false,
      reason: 'too_far_ahead',
    });
    const { user: stranger } = await app.deps.store.users.findOrCreateByPhone(
      '+15125559999',
      app.clock.now(),
    );
    expect(
      await createRequest(app.deps, stranger, {
        activity: 'basketball',
        spots: 2,
        startsAt: TONIGHT,
        location: 'greg',
      }),
    ).toEqual({ ok: false, reason: 'onboarding_incomplete' });
  });
});
