/**
 * Edge cases where the newer request features meet each other: invites to
 * people who did not list the activity, the group chat that grows with each
 * yes, game names, the daily invite limit, quiet hours, cancelling, opting
 * out, and what the AI is shown about closed invites.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PhotonMessaging, type PhotonTransport } from '../../src/adapters/photon/client.js';
import { buildState } from '../../src/app/agentContext.js';
import {
  cancelRequest,
  createRequest,
  respondToInvite,
  syncGroup,
} from '../../src/app/requests.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

const TONIGHT = new Date(START.getTime() + 4 * HOUR);
const DAY = 24 * HOUR;

describe('feature interactions', () => {
  let app: TestApp;
  let kagan: User;
  beforeEach(async () => {
    app = await createTestApp();
    kagan = await app.onboardedUser('Kagan', ['basketball']);
  });
  afterEach(() => app.close());

  const ask = async (
    who: User,
    input: Partial<Parameters<typeof createRequest>[2]> = {},
  ): Promise<string> => {
    const result = await createRequest(app.deps, who, {
      activity: 'basketball',
      spots: 2,
      startsAt: TONIGHT,
      location: 'greg',
      // These tests have several people asking for hoops at once on purpose.
      fileAnyway: true,
      ...input,
    });
    if (!result.ok) throw new Error(`request not created: ${result.reason}`);
    await app.worker.runUntilIdle();
    return result.requestId;
  };
  const yes = async (who: User, requestId: string) => {
    const result = await respondToInvite(app.deps, who, requestId, true);
    await app.worker.runUntilIdle();
    return result;
  };
  const chat = () => app.messaging.groups[0]!;
  const status = async (requestId: string) =>
    (await app.deps.store.requests.findById(requestId))!.status;

  it('puts someone who said yes to trying it into the group, with the category added', async () => {
    const runner = await app.onboardedUser('Runner', ['food']);
    const requestId = await ask(kagan, { activity: 'pickleball', location: 'whitaker' });
    expect(app.messaging.lastTextTo(runner.phone)).toContain('would you be down to try it?');

    expect(await yes(runner, requestId)).toMatchObject({
      outcome: 'accepted',
      groupChat: 'creating',
    });
    expect(chat().to).toEqual([kagan.phone, runner.phone]);
    expect((await app.deps.store.users.getInterests(runner.id)).categories).toContain('sports');
  });

  it('writes the game name into the intro, join lines and check-in', async () => {
    const fans = await Promise.all(
      ['Sam', 'Alex'].map((n) => app.onboardedUser(n, ['watching_sports'])),
    );
    const requestId = await ask(kagan, {
      activity: 'watching_sports',
      location: 'DKR',
      event: 'texas vs ou game',
      note: 'tailgating first',
    });
    await yes(fans[0]!, requestId);
    await yes(fans[1]!, requestId);

    expect(chat().body).toBe(
      'moots here. kagan and sam: watching the texas vs ou game at DKR, 7pm tonight. kagan says: "tailgating first". have fun, i\'ll stay out of the way.',
    );
    expect(app.messaging.messagesIn(chat().id)).toEqual([
      "alex is in: watching the texas vs ou game at DKR, 7pm tonight. that's everyone, have fun.",
    ]);
    await app.advance(6 * HOUR + MINUTE);
    expect(app.messaging.lastTextTo(fans[0]!.phone)).toBe(
      'did watching the texas vs ou game at DKR end up happening? did you make it?',
    );
  });

  it('does not add someone to the group who opted out before the group job ran', async () => {
    const [sam, alex] = await Promise.all(
      ['Sam', 'Alex'].map((n) => app.onboardedUser(n, ['basketball'])),
    );
    const requestId = await ask(kagan, { spots: 3 });
    await yes(sam!, requestId);
    // Alex says yes, then STOP lands before the group job runs.
    await respondToInvite(app.deps, alex!, requestId, true);
    await app.deps.store.users.update(alex!.id, { optedOutAt: app.clock.now() });
    await app.worker.runUntilIdle();

    expect(chat().to).toEqual([kagan.phone, sam!.phone]);
    expect(app.messaging.messagesIn(chat().id)).toEqual([]);
  });

  it('does not start a group chat with someone who opted out before it existed', async () => {
    const [sam, alex] = await Promise.all(
      ['Sam', 'Alex'].map((n) => app.onboardedUser(n, ['basketball'])),
    );
    const requestId = await ask(kagan, { spots: 3 });
    await respondToInvite(app.deps, sam!, requestId, true);
    await app.deps.store.users.update(sam!.id, { optedOutAt: app.clock.now() });
    await app.worker.runUntilIdle();
    expect(app.messaging.groups).toHaveLength(0);

    // The next yes starts the chat, without Sam.
    await yes(alex!, requestId);
    expect(chat().to).toEqual([kagan.phone, alex!.phone]);
  });

  it('keeps looking after everyone is at their daily limit, and finds them a day later', async () => {
    const [sam] = await Promise.all([app.onboardedUser('Sam', ['basketball'])]);
    const other = await app.onboardedUser('Other', ['basketball']);
    const another = await app.onboardedUser('Another', ['basketball']);
    // Sam gets four invites from their requests, reaching the limit.
    for (const [i, who] of [other, other, another, another].entries()) {
      await ask(who, {
        startsAt: new Date(START.getTime() + 2 * DAY + i * HOUR),
        location: `${i}`,
      });
    }
    app.messaging.texts.length = 0;

    // Kagan's game is three days out; nobody can be asked today.
    const requestId = await ask(kagan, { startsAt: new Date(START.getTime() + 3 * DAY) });
    expect(app.messaging.textsTo(sam.phone)).toHaveLength(0);
    expect(await status(requestId)).toBe('open');

    // The heads-up goes out once, however many times moots looks again.
    await app.advance(10 * MINUTE);
    await app.advance(5 * HOUR);
    const headsUps = app.messaging
      .textsTo(kagan.phone)
      .filter((t) => t.startsWith("asked everyone who's around"));
    expect(headsUps).toHaveLength(1);

    // A day later Sam's limit has reset and moots invites Sam.
    await app.advance(DAY);
    expect(app.messaging.textsTo(sam.phone).join(' ')).toContain('Kagan needs 2 for hoops');
  });

  it('holds the hourly re-check overnight instead of inviting at 3am', async () => {
    await app.onboardedUser('Sam', ['basketball']);
    // Game tomorrow at 7pm; the pool runs out this afternoon.
    const requestId = await ask(kagan, { startsAt: new Date(TONIGHT.getTime() + DAY) });
    await app.advance(10 * MINUTE);
    const newcomer = await app.onboardedUser('Late', ['basketball']);
    app.messaging.texts.length = 0;

    // Jump to 1am: nothing goes out during quiet hours.
    await app.advance(10 * HOUR);
    expect(app.messaging.textsTo(newcomer.phone)).toHaveLength(0);
    // By 9am the newcomer has been asked.
    await app.advance(8 * HOUR);
    expect(app.messaging.textsTo(newcomer.phone).join(' ')).toContain('you in?');
    expect(await status(requestId)).toBe('open');
  });

  it('a one-spot request makes the chat and closes at the first yes, with no join line', async () => {
    const [sam] = await Promise.all([app.onboardedUser('Sam', ['basketball'])]);
    const requestId = await ask(kagan, { spots: 1 });
    expect(await yes(sam, requestId)).toMatchObject({ groupChat: 'creating' });
    expect(chat().to).toEqual([kagan.phone, sam.phone]);
    expect(app.messaging.messagesIn(chat().id)).toEqual([]);
    expect(await status(requestId)).toBe('filled');
  });

  it('shows people who missed a filled game what happened, and keeps their other invite open', async () => {
    const [sam, taylor] = await Promise.all(
      ['Sam', 'Taylor'].map((n) => app.onboardedUser(n, ['basketball'])),
    );
    const other = await app.onboardedUser('Other', ['basketball']);
    const filled = await ask(kagan, { spots: 1 });
    const stillOpen = await ask(other, { spots: 2, location: 'clark' });
    await yes(sam!, filled);

    const state = await buildState(app.deps, taylor!);
    expect(state.closed_invites).toEqual([
      expect.objectContaining({ request_id: filled, ended: 'filled', from: 'Kagan' }),
    ]);
    expect(state.open_invites).toEqual([expect.objectContaining({ request_id: stillOpen })]);
  });

  it('after a cancel in the group, a late yes is refused and shown as called off', async () => {
    const [sam, alex] = await Promise.all(
      ['Sam', 'Alex'].map((n) => app.onboardedUser(n, ['basketball'])),
    );
    const requestId = await ask(kagan, { spots: 3 });
    await yes(sam!, requestId);
    await cancelRequest(app.deps, kagan, requestId);

    expect(await respondToInvite(app.deps, alex!, requestId, true)).toMatchObject({ ok: false });
    expect((await buildState(app.deps, alex!)).closed_invites).toEqual([
      expect.objectContaining({ ended: 'called_off' }),
    ]);
    await syncGroup(app.deps, requestId);
    expect(chat().to).toEqual([kagan.phone, sam!.phone]);
  });

  it('a yes to trying it on a full game still adds the interest, but no spot', async () => {
    const [sam] = await Promise.all([app.onboardedUser('Sam', ['pickleball'])]);
    const runner = await app.onboardedUser('Runner', ['food']);
    const requestId = await ask(kagan, { activity: 'pickleball', spots: 1, location: 'whitaker' });
    // Wave 1 is Sam alone; wave 2 asks Runner whether they would try it.
    await app.advance(10 * MINUTE);
    await yes(sam, requestId);

    expect(await respondToInvite(app.deps, runner, requestId, true)).toMatchObject({ ok: false });
    expect((await app.deps.store.users.getInterests(runner.id)).categories).toContain('sports');
    expect(chat().to).toEqual([kagan.phone, sam.phone]);
  });

  it('creates the chat on the requester line and adds people from that same line', async () => {
    const [sam, alex] = await Promise.all(
      ['Sam', 'Alex'].map((n) => app.onboardedUser(n, ['basketball'])),
    );
    kagan = await app.deps.store.users.update(kagan.id, { linePhone: '+15125559999' });
    await app.deps.store.users.update(alex!.id, { linePhone: '+15125558888' });
    const requestId = await ask(kagan, { spots: 2 });
    await yes(sam!, requestId);
    await yes(alex!, requestId);

    expect(chat().line).toBe('+15125559999');
    expect((await app.deps.store.requests.findById(requestId))!.groupLinePhone).toBe(
      '+15125559999',
    );
  });

  it('runs the whole flow on a shared Photon line as test-mode texts', async () => {
    const sent: { to: string; body: string }[] = [];
    const transport: PhotonTransport = {
      sendDirect: (to, body) => {
        sent.push({ to, body });
        return Promise.resolve(null);
      },
      sendPoll: () => Promise.resolve(null),
      createGroup: () => Promise.reject(new Error('shared lines cannot create groups')),
      addMember: () => Promise.reject(new Error('shared lines cannot add members')),
      sendToGroup: () => Promise.reject(new Error('shared lines cannot post in groups')),
      setTyping: () => Promise.resolve(),
      setBackground: () => Promise.resolve(),
      removeMember: () => Promise.reject(new Error('shared lines cannot remove members')),
    };
    app.deps.messaging = new PhotonMessaging({ transport, lineType: 'shared' });
    const [sam, alex] = await Promise.all(
      ['Sam', 'Alex'].map((n) => app.onboardedUser(n, ['basketball'])),
    );
    const requestId = await ask(kagan, { spots: 2 });
    await yes(sam!, requestId);
    await yes(alex!, requestId);

    const to = (phone: string) => sent.filter((s) => s.to === phone).map((s) => s.body);
    expect(to(kagan.phone).some((b) => b.includes('moots here. kagan and sam'))).toBe(true);
    // Alex was never in the simulated chat's intro, but gets the join line, which repeats the plan.
    expect(
      to(alex!.phone).some((b) =>
        b.includes("alex is in: hoops at greg, 7pm tonight. that's everyone"),
      ),
    ).toBe(true);
    expect(to(sam!.phone).some((b) => b.includes('alex is in'))).toBe(true);
    expect(await status(requestId)).toBe('filled');
  });

  it('one person invited to two games can be in both group chats', async () => {
    const [sam, alex, jo] = await Promise.all(
      ['Sam', 'Alex', 'Jo'].map((n) => app.onboardedUser(n, ['basketball'])),
    );
    const first = await ask(kagan, { spots: 1 });
    const second = await ask(alex!, {
      spots: 1,
      location: 'clark',
      startsAt: new Date(TONIGHT.getTime() + DAY),
    });
    await yes(sam!, first);
    await yes(sam!, second);
    expect(app.messaging.groups).toHaveLength(2);
    expect(app.messaging.groups.every((g) => g.to.includes(sam!.phone))).toBe(true);
    expect(jo).toBeDefined();
  });
});
