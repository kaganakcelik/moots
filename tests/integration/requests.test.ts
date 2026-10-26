import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  answerCheckin,
  cancelRequest,
  createRequest,
  leaveGame,
  respondToInvite,
  syncGroup,
  updateRequest,
} from '../../src/app/requests.js';
import { optOut } from '../../src/app/onboarding.js';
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

    // First yes: the group chat starts with Kagan and Sam.
    expect(await respondToInvite(app.deps, sam!, requestId, true)).toMatchObject({
      outcome: 'accepted',
      groupChat: 'creating',
    });
    await app.worker.runUntilIdle();
    expect(app.messaging.groups).toHaveLength(1);
    const chat = app.messaging.groups[0]!;
    expect(chat.to).toEqual([kagan.phone, sam!.phone]);
    expect(chat.body).toBe(
      "moots here. kagan and sam: hoops at greg, 7pm tonight. have fun, i'll stay out of the way.",
    );
    // Plain text only: a link in a new chat's first message hurts deliverability.
    expect(chat.body).not.toMatch(/https?:/);
    // The group shows it, so the requester gets no separate text.
    expect(app.messaging.textsTo(kagan.phone)).toHaveLength(0);
    expect((await app.deps.store.requests.findById(requestId))!.status).toBe('open');

    // Second yes takes the last spot: Alex joins the same chat and it closes.
    expect(await respondToInvite(app.deps, alex!, requestId, true)).toMatchObject({
      outcome: 'accepted',
      groupChat: 'adding',
    });
    await app.worker.runUntilIdle();
    expect(app.messaging.groups).toHaveLength(1);
    expect(chat.to).toEqual([kagan.phone, sam!.phone, alex!.phone]);
    expect(app.messaging.messagesIn(chat.id)).toEqual([
      "alex is in: hoops at greg, 7pm tonight. that's everyone, have fun.",
    ]);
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

  it('never invites someone more than 4 times in a day', async () => {
    const [sam] = await hoopers(1);
    const others = [];
    for (const name of ['Jordan', 'Mia', 'Ana', 'Bo']) {
      others.push(await app.onboardedUser(name, ['basketball']));
    }

    // Five different people each ask for hoops; Sam is eligible for all five.
    for (const requester of [kagan, ...others]) {
      await createRequest(app.deps, requester, {
        activity: 'basketball',
        spots: 3,
        startsAt: TONIGHT,
        location: 'greg',
        fileAnyway: true,
      });
      await app.worker.runUntilIdle();
    }
    const invitesToSam = app.messaging.textsTo(sam!.phone).filter((t) => t.includes('you in?'));
    expect(invitesToSam).toHaveLength(4);
  });

  it('asks people whose category it is first, and never the requester', async () => {
    const runner = await app.onboardedUser('Runner', ['food']);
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

  it("quotes the requester's note in invites and the group intro, minus any link", async () => {
    const [sam] = await hoopers(1);
    await createRequest(app.deps, kagan, {
      activity: 'basketball',
      spots: 1,
      startsAt: TONIGHT,
      location: 'greg',
      note: 'full court, bring a ball. pics at https://insta.gram/x',
    });
    await app.worker.runUntilIdle();
    expect(app.messaging.lastTextTo(sam!.phone)).toBe(
      'Kagan needs 1 more for hoops at greg, 7pm tonight. kagan says: "full court, bring a ball. pics at". you in? ' +
        "(if yes i'll put you in a group chat, so they'll see your number)",
    );
  });

  it('writes the game into the sentence when watching sports, and ignores it otherwise', async () => {
    const fan = await app.onboardedUser('Fan', ['watching_sports']);
    const [sam] = await hoopers(1);
    await createRequest(app.deps, kagan, {
      activity: 'watching_sports',
      spots: 1,
      startsAt: TONIGHT,
      location: 'DKR',
      event: 'the texas vs ou game',
    });
    await createRequest(app.deps, kagan, {
      activity: 'basketball',
      spots: 1,
      startsAt: TONIGHT,
      location: 'greg',
      event: 'pickup run',
    });
    await app.worker.runUntilIdle();

    expect(app.messaging.lastTextTo(fan.phone)).toBe(
      'Kagan needs 1 more for watching the texas vs ou game at DKR, 7pm tonight. you in? ' +
        "(if yes i'll put you in a group chat, so they'll see your number)",
    );
    expect(app.messaging.lastTextTo(sam!.phone)).toContain('Kagan needs 1 more for hoops at greg');
  });

  it('goes straight to everyone else when nobody picked its category', async () => {
    const [runner, lifter] = await Promise.all([
      app.onboardedUser('Runner', ['food']),
      app.onboardedUser('Lifter', ['studying']),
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

  it('adds the category to the interests of someone who says yes to trying it', async () => {
    const [runner, lifter] = await Promise.all([
      app.onboardedUser('Runner', ['food']),
      app.onboardedUser('Lifter', ['coffee']),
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
    expect((await app.deps.store.users.getInterests(runner.id)).categories.sort()).toEqual([
      'hanging_out',
      'sports',
    ]);
    expect((await app.deps.store.users.getInterests(lifter.id)).categories).toEqual([
      'hanging_out',
    ]);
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

  it('keeps looking until the start, then closes with whoever is in', async () => {
    const [sam] = await hoopers(2);
    const requestId = idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, sam!, requestId, true);
    await app.worker.runUntilIdle();
    expect(app.messaging.groups[0]!.to).toEqual([kagan.phone, sam!.phone]);

    // Everyone has been asked: the requester hears so once, and it stays open.
    await app.advance(10 * MINUTE);
    expect(app.messaging.textsTo(kagan.phone)).toEqual([
      "asked everyone who's around for hoops, 1 in so far. i'll keep looking till 7pm tonight.",
    ]);
    await app.advance(2 * HOUR);
    expect((await app.deps.store.requests.findById(requestId))!.status).toBe('open');
    expect(app.messaging.textsTo(kagan.phone)).toHaveLength(1);

    // At the start time it closes as a smaller game, with nothing more to say.
    await app.advance(2 * HOUR);
    expect((await app.deps.store.requests.findById(requestId))!.status).toBe('partial');
    expect(app.messaging.textsTo(kagan.phone)).toHaveLength(1);
  });

  it('tells the requester everyone was asked only once, however many times it looks again', async () => {
    await hoopers(1);
    const requestId = idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();
    // Wave 2 finds nobody, then moots looks again every hour.
    await app.advance(10 * MINUTE);
    for (let i = 0; i < 3; i++) await app.advance(HOUR);

    // Counted in the database rather than in the fake provider, which
    // remembers send keys forever and hid this bug before.
    const sent = (await app.deps.store.messages.recent(kagan.id, 50)).filter((m) =>
      m.body.startsWith("asked everyone who's around"),
    );
    expect(sent).toHaveLength(1);
    expect((await app.deps.store.requests.findById(requestId))!.everyoneAskedAt).not.toBeNull();
  });

  it('keeps inviting after the group chat starts, and adds later yeses to it', async () => {
    const people = await hoopers(8);
    const requestId = idOf(await hoopRequest(3));
    await app.worker.runUntilIdle();
    const wave1 = invited();
    const first = people.find((p) => p.phone === wave1[0])!;
    await respondToInvite(app.deps, first, requestId, true);
    await app.worker.runUntilIdle();

    // Wave 2 still goes out, and a yes from it joins the same chat.
    await app.advance(10 * MINUTE);
    const late = people.find((p) => !wave1.includes(p.phone))!;
    expect(app.messaging.lastTextTo(late.phone)).toContain('you in?');
    expect(await respondToInvite(app.deps, late, requestId, true)).toMatchObject({
      groupChat: 'adding',
    });
    await app.worker.runUntilIdle();

    const chat = app.messaging.groups[0]!;
    expect(app.messaging.groups).toHaveLength(1);
    expect(chat.to).toEqual([kagan.phone, first.phone, late.phone]);
    expect(app.messaging.messagesIn(chat.id)).toEqual([
      `${late.firstName!.toLowerCase()} is in: hoops at greg, 7pm tonight. 1 spot left, still asking around.`,
    ]);
  });

  it('accepts a yes hours after the invite while the game is still ahead', async () => {
    const [sam] = await hoopers(1);
    const requestId = idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();
    await app.advance(3 * HOUR);
    expect(await respondToInvite(app.deps, sam!, requestId, true)).toMatchObject({
      outcome: 'accepted',
    });
  });

  it('tells the requester about no takers only at the start time', async () => {
    await hoopers(1);
    const requestId = idOf(await hoopRequest(2));
    await app.worker.runUntilIdle();
    await app.advance(10 * MINUTE);
    await app.advance(3 * HOUR);
    expect(app.messaging.textsTo(kagan.phone).join(' ')).not.toContain('no takers');
    await app.advance(HOUR);
    expect((await app.deps.store.requests.findById(requestId))!.status).toBe('unfilled');
    expect(app.messaging.lastTextTo(kagan.phone)).toContain('no takers for hoops');
  });

  it('makes one chat when the first two yeses land together', async () => {
    const [sam, alex] = await hoopers(2);
    const requestId = idOf(await hoopRequest(3));
    await app.worker.runUntilIdle();
    await Promise.all([
      respondToInvite(app.deps, sam!, requestId, true),
      respondToInvite(app.deps, alex!, requestId, true),
    ]);
    await app.worker.runUntilIdle();
    expect(app.messaging.groups).toHaveLength(1);
    expect([...app.messaging.groups[0]!.to].sort()).toEqual(
      [kagan.phone, sam!.phone, alex!.phone].sort(),
    );
    expect(app.messaging.messagesIn(app.messaging.groups[0]!.id)).toEqual([]);
  });

  it('never adds anyone twice or repeats a join line when the group job reruns', async () => {
    const [sam, alex] = await hoopers(2);
    const requestId = idOf(await hoopRequest(3));
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, sam!, requestId, true);
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, alex!, requestId, true);
    await app.worker.runUntilIdle();
    await syncGroup(app.deps, requestId);
    await syncGroup(app.deps, requestId);

    const chat = app.messaging.groups[0]!;
    expect(chat.to).toEqual([kagan.phone, sam!.phone, alex!.phone]);
    expect(app.messaging.messagesIn(chat.id)).toHaveLength(1);
  });

  it('tells the group once when the requester cancels, and adds nobody after', async () => {
    const [sam, alex] = await hoopers(2);
    const requestId = idOf(await hoopRequest(3));
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, sam!, requestId, true);
    await app.worker.runUntilIdle();

    expect(await cancelRequest(app.deps, kagan, requestId)).toEqual({ ok: true });
    const chat = app.messaging.groups[0]!;
    expect(app.messaging.messagesIn(chat.id)).toEqual([
      'heads up, kagan called off hoops 7pm tonight.',
    ]);
    expect(app.messaging.textsTo(sam!.phone).at(-1)).not.toContain('called off');
    expect(await respondToInvite(app.deps, alex!, requestId, true)).toMatchObject({ ok: false });
    await syncGroup(app.deps, requestId);
    expect(chat.to).toEqual([kagan.phone, sam!.phone]);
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

  it('refuses the same request twice, whether it is still looking or already filled', async () => {
    const [sam] = await hoopers(3);
    const first = idOf(await hoopRequest(1));
    await app.worker.runUntilIdle();

    // Same activity, ten minutes later: a repeat, nothing filed, nobody re-invited.
    const again = await hoopRequest(1, new Date(TONIGHT.getTime() + 10 * MINUTE));
    expect(again).toMatchObject({
      ok: false,
      reason: 'duplicate_request',
      existing: { request_id: first, status: 'open' },
    });
    const invitesBefore = app.messaging.texts.length;
    await app.worker.runUntilIdle();
    expect(app.messaging.texts.length).toBe(invitesBefore);

    // Still a repeat once it has filled.
    await respondToInvite(app.deps, sam!, first, true);
    await app.worker.runUntilIdle();
    expect(await hoopRequest(1)).toMatchObject({
      reason: 'duplicate_request',
      existing: { status: 'filled' },
    });

    // A different game later, or a different activity, is fine.
    expect(await hoopRequest(1, new Date(TONIGHT.getTime() + 2 * HOUR))).toMatchObject({
      ok: true,
    });
    expect(
      await createRequest(app.deps, kagan, {
        activity: 'running',
        spots: 1,
        startsAt: TONIGHT,
        location: 'town lake',
      }),
    ).not.toMatchObject({ reason: 'duplicate_request' });
  });

  describe('after people are in', () => {
    const statusOf = async (requestId: string) =>
      (await app.deps.store.requests.findById(requestId))!.status;

    it('lets the organizer call off a full game, telling the group once, with no check-in', async () => {
      const [sam] = await hoopers(3);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();
      expect(await statusOf(requestId)).toBe('filled');

      expect(await cancelRequest(app.deps, kagan, requestId)).toEqual({ ok: true });
      expect(await statusOf(requestId)).toBe('cancelled');
      const chat = app.messaging.groups[0]!;
      expect(app.messaging.messagesIn(chat.id)).toEqual([
        'heads up, kagan called off hoops 7pm tonight.',
      ]);
      await app.advance(6 * HOUR + MINUTE);
      expect(app.messaging.texts.filter((t) => t.body.includes('end up happening'))).toHaveLength(
        0,
      );
    });

    it('does not let anyone cancel a game that has started', async () => {
      const requestId = idOf(await hoopRequest(1));
      app.clock.advance(4 * HOUR + MINUTE);
      expect(await cancelRequest(app.deps, kagan, requestId)).toEqual({
        ok: false,
        reason: 'already_started',
      });
    });

    it('takes a player out of a full game, tells the group, and finds someone new', async () => {
      const people = await hoopers(7);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      const wave1 = invited();
      const [sam, alex] = people.filter((p) => wave1.includes(p.phone));
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();
      const chat = app.messaging.groups[0]!;
      expect(chat.to).toEqual([kagan.phone, sam!.phone]);

      expect(await leaveGame(app.deps, sam!, requestId)).toEqual({ ok: true });
      await app.worker.runUntilIdle();
      expect(chat.to).toEqual([kagan.phone]);
      // Which two people were in wave 1 depends on random ids, so use the real name.
      expect(app.messaging.messagesIn(chat.id)).toEqual([
        `${sam!.firstName!.toLowerCase()} can't make it anymore, so there's 1 spot open again. asking around.`,
      ]);
      expect(await statusOf(requestId)).toBe('open');

      // People closed out by the fill can take it, and are added to the same chat.
      await respondToInvite(app.deps, alex!, requestId, true);
      await app.worker.runUntilIdle();
      expect(chat.to).toEqual([kagan.phone, alex!.phone]);
      expect(await statusOf(requestId)).toBe('filled');

      // Only the people still in get the check-in.
      await app.advance(6 * HOUR + MINUTE);
      expect(app.messaging.lastTextTo(alex!.phone)).toContain('end up happening');
      expect(app.messaging.lastTextTo(sam!.phone)).not.toContain('end up happening');
    });

    it("refuses to 'leave' your own game, a game you're not in, or one that started", async () => {
      const [sam, alex] = await hoopers(3);
      const requestId = idOf(await hoopRequest(2));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();

      expect(await leaveGame(app.deps, kagan, requestId)).toEqual({
        ok: false,
        reason: 'organizer',
      });
      expect(await leaveGame(app.deps, alex!, requestId)).toEqual({
        ok: false,
        reason: 'not_in_game',
      });
      app.clock.advance(4 * HOUR + MINUTE);
      expect(await leaveGame(app.deps, sam!, requestId)).toEqual({
        ok: false,
        reason: 'already_started',
      });
    });
  });

  describe('editing a game', () => {
    const at = (h: number) => new Date(START.getTime() + h * HOUR); // START is 3pm
    const inviteCount = async (requestId: string) =>
      (await app.deps.store.invites.listForRequest(requestId)).length;

    it('corrects unanswered invites instead of inviting anyone again', async () => {
      const people = await hoopers(3);
      const requestId = idOf(await hoopRequest(2));
      await app.worker.runUntilIdle();
      const before = await inviteCount(requestId);
      app.messaging.texts.length = 0;

      expect(
        await updateRequest(app.deps, kagan, requestId, { startsAt: at(5), location: 'the rec' }),
      ).toMatchObject({ ok: true, changed: ['time', 'location'], status: 'looking' });
      await app.worker.runUntilIdle();

      expect(await inviteCount(requestId)).toBe(before);
      for (const p of people) {
        expect(app.messaging.textsTo(p.phone)).toEqual([
          "update from kagan: hoops at the rec, 8pm tonight. you in? (if yes i'll put you in a group chat, so they'll see your number)",
        ]);
      }
      expect(app.messaging.textsTo(kagan.phone)).toHaveLength(0);
    });

    it('tells the group chat once, and moves the close and check-in with the time', async () => {
      const [sam] = await hoopers(3);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();
      const chat = app.messaging.groups[0]!;

      await updateRequest(app.deps, kagan, requestId, { startsAt: at(6) }); // 9pm
      await app.worker.runUntilIdle();
      expect(app.messaging.messagesIn(chat.id)).toEqual([
        'update from kagan: hoops at greg, 9pm tonight.',
      ]);

      // The old 7pm check-in (9pm) does not fire; the new one (11pm) does.
      await app.advance(6 * HOUR + MINUTE);
      expect(app.messaging.textsTo(sam!.phone).join(' ')).not.toContain('end up happening');
      await app.advance(2 * HOUR);
      expect(app.messaging.lastTextTo(sam!.phone)).toContain('end up happening');
    });

    it('reopens a full game that grows, and closes one that shrinks to who is in', async () => {
      const people = await hoopers(7);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      const [sam, alex] = people.filter((p) => invited().includes(p.phone));
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();

      expect(await updateRequest(app.deps, kagan, requestId, { spots: 2 })).toMatchObject({
        ok: true,
        status: 'looking',
      });
      await respondToInvite(app.deps, alex!, requestId, true);
      await app.worker.runUntilIdle();
      expect((await app.deps.store.requests.findById(requestId))!.status).toBe('filled');

      expect(await updateRequest(app.deps, kagan, requestId, { spots: 1 })).toEqual({
        ok: false,
        reason: 'fewer_than_already_in',
        peopleIn: 2,
      });
    });

    it('closes an open game when it shrinks to exactly who has said yes', async () => {
      const [sam] = await hoopers(3);
      const requestId = idOf(await hoopRequest(3));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      expect(await updateRequest(app.deps, kagan, requestId, { spots: 1 })).toMatchObject({
        status: 'full',
      });
    });

    it('holds the notice overnight and sends only the last of several edits', async () => {
      await hoopers(1);
      app.clock.set(new Date(START.getTime() + 8.5 * HOUR)); // 11:30pm
      const requestId = idOf(await hoopRequest(1, new Date(START.getTime() + 24 * HOUR)));
      await app.worker.runUntilIdle();
      app.messaging.texts.length = 0;

      expect(
        await updateRequest(app.deps, kagan, requestId, { location: 'the rec' }),
      ).toMatchObject({ noticeHeldUntil: 'tomorrow at 8am' });
      app.clock.advance(MINUTE);
      await updateRequest(app.deps, kagan, requestId, { location: 'clark' });
      await app.worker.runUntilIdle();
      expect(app.messaging.texts).toHaveLength(0);

      await app.advance(9 * HOUR); // past 8am
      const sent = app.messaging.texts.filter((t) => t.body.startsWith('update from kagan'));
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toContain('at clark');
    });

    it('checks new text, and refuses edits that are not allowed', async () => {
      const [sam] = await hoopers(1);
      const requestId = idOf(await hoopRequest(1));
      expect(
        await updateRequest(app.deps, kagan, requestId, { location: 'my apartment' }),
      ).toMatchObject({
        ok: false,
        reason: 'not_allowed',
        problem: 'private_place',
      });
      expect(await updateRequest(app.deps, sam!, requestId, { location: 'clark' })).toMatchObject({
        reason: 'not_yours',
      });
      expect(await updateRequest(app.deps, kagan, requestId, { location: 'greg' })).toMatchObject({
        reason: 'nothing_to_change',
      });
      app.clock.advance(4 * HOUR + MINUTE);
      expect(await updateRequest(app.deps, kagan, requestId, { location: 'clark' })).toMatchObject({
        reason: 'already_started',
      });
    });
  });

  describe('an organizer who opts out', () => {
    it('quietly calls off a game nobody has joined', async () => {
      const people = await hoopers(3);
      const requestId = idOf(await hoopRequest(2));
      await app.worker.runUntilIdle();
      app.messaging.texts.length = 0;

      await app.text(kagan.phone, 'STOP');
      expect((await app.deps.store.requests.findById(requestId))!.status).toBe('cancelled');
      for (const p of people) expect(app.messaging.textsTo(p.phone)).toHaveLength(0);
      // No more invites later either.
      await app.advance(HOUR);
      for (const p of people) expect(app.messaging.textsTo(p.phone)).toHaveLength(0);
    });

    it('calls off a game people are in, tells the group, and drops the check-in', async () => {
      const [sam] = await hoopers(3);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();
      const chat = app.messaging.groups[0]!;

      await app.text(kagan.phone, 'STOP');
      expect((await app.deps.store.requests.findById(requestId))!.status).toBe('cancelled');
      expect(app.messaging.messagesIn(chat.id)).toEqual([
        'heads up, kagan called off hoops 7pm tonight.',
      ]);
      await app.advance(6 * HOUR + MINUTE);
      expect(app.messaging.texts.filter((t) => t.body.includes('end up happening'))).toHaveLength(
        0,
      );
    });

    it('leaves the game alone when a player in the chat opts out', async () => {
      const [sam] = await hoopers(3);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();
      await app.text(sam!.phone, 'STOP');
      expect((await app.deps.store.requests.findById(requestId))!.status).toBe('filled');
    });
  });

  describe('someone who said yes and then opts out', () => {
    const statusOf = async (requestId: string) =>
      (await app.deps.store.requests.findById(requestId))!.status;

    it('frees their spot if they were not in the group chat yet', async () => {
      const people = await hoopers(6);
      const requestId = idOf(await hoopRequest(2));
      await app.worker.runUntilIdle();
      // Two people from wave 1; which five are in it depends on random ids.
      const [sam, alex] = people.filter((p) => invited().includes(p.phone));
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();
      // Alex says yes, then opts out before being added to the chat.
      await respondToInvite(app.deps, alex!, requestId, true);
      await optOut(app.deps, alex!);
      await app.worker.runUntilIdle();

      expect(await statusOf(requestId)).toBe('open');
      expect((await app.deps.store.invites.find(requestId, alex!.id))!.status).toBe('declined');
      expect(app.messaging.groups[0]!.to).toEqual([kagan.phone, sam!.phone]);
    });

    it('reopens a filled game, invites again, and sends one check-in', async () => {
      const people = await hoopers(7);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      const wave1 = invited();
      const [first, second] = people.filter((p) => wave1.includes(p.phone));

      // The only spot fills, then that person opts out before the chat is made.
      await respondToInvite(app.deps, first!, requestId, true);
      expect(await statusOf(requestId)).toBe('filled');
      await optOut(app.deps, first!);
      await app.worker.runUntilIdle();
      expect(await statusOf(requestId)).toBe('open');
      expect(app.messaging.groups).toHaveLength(0);

      // Invites resume: the two people not in wave 1 are asked now.
      const others = people.filter((p) => !wave1.includes(p.phone));
      for (const person of others) {
        expect(app.messaging.lastTextTo(person.phone)).toContain('you in?');
      }

      // Someone closed out by the fill can still take the spot.
      expect(await respondToInvite(app.deps, second!, requestId, true)).toMatchObject({
        outcome: 'accepted',
      });
      await app.worker.runUntilIdle();
      expect(await statusOf(requestId)).toBe('filled');
      expect(app.messaging.groups[0]!.to).toEqual([kagan.phone, second!.phone]);

      await app.advance(6 * HOUR + MINUTE);
      const checkins = app.messaging
        .textsTo(kagan.phone)
        .filter((t) => t.includes('end up happening'));
      expect(checkins).toHaveLength(1);
    });

    it('keeps the spot of someone already in the group chat', async () => {
      const [sam] = await hoopers(3);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      await app.worker.runUntilIdle();
      await app.text(sam!.phone, 'STOP');

      expect(await statusOf(requestId)).toBe('filled');
      expect((await app.deps.store.invites.find(requestId, sam!.id))!.status).toBe('accepted');
    });

    it('leaves a game that has already started alone', async () => {
      const [sam] = await hoopers(3);
      const requestId = idOf(await hoopRequest(1));
      await app.worker.runUntilIdle();
      await respondToInvite(app.deps, sam!, requestId, true);
      app.clock.advance(4 * HOUR + MINUTE);
      await optOut(app.deps, sam!);

      expect(await statusOf(requestId)).toBe('filled');
      expect((await app.deps.store.invites.find(requestId, sam!.id))!.status).toBe('accepted');
    });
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
