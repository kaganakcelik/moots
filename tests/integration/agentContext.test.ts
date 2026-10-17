import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildState } from '../../src/app/agentContext.js';
import { cancelRequest, createRequest, respondToInvite } from '../../src/app/requests.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, START, type TestApp } from '../helpers.js';

/** 7pm the same evening; the test clock starts at 3pm. */
const TONIGHT = new Date(START.getTime() + 4 * HOUR);

describe('what the AI is shown about closed invites', () => {
  let app: TestApp;
  let kagan: User;
  let sam: User;
  let taylor: User;

  beforeEach(async () => {
    app = await createTestApp();
    kagan = await app.onboardedUser('Kagan', ['basketball']);
    sam = await app.onboardedUser('Sam', ['basketball']);
    taylor = await app.onboardedUser('Taylor', ['basketball']);
  });
  afterEach(() => app.close());

  /** Kagan asks for one person; Sam and Taylor are both invited. */
  const kaganAsks = async () => {
    const result = await createRequest(app.deps, kagan, {
      activity: 'basketball',
      spots: 1,
      startsAt: TONIGHT,
      location: 'greg',
    });
    if (!result.ok) throw new Error(result.reason);
    await app.worker.runUntilIdle();
    return result.requestId;
  };

  const closedFor = async (user: User) =>
    (await buildState(app.deps, user)).closed_invites as Record<string, unknown>[];

  it('shows a person the game that filled before they answered, and who it was from', async () => {
    const requestId = await kaganAsks();
    await respondToInvite(app.deps, sam, requestId, true);
    await app.worker.runUntilIdle();

    expect(await closedFor(taylor)).toEqual([
      expect.objectContaining({
        request_id: requestId,
        from: 'Kagan',
        ended: 'filled',
        activity_casual: 'hoops',
        location: 'greg',
      }),
    ]);
    expect((await buildState(app.deps, taylor)).open_invites).toEqual([]);
  });

  it('says a request was called off, or that it started without filling', async () => {
    const cancelled = await kaganAsks();
    await cancelRequest(app.deps, kagan, cancelled);
    expect((await closedFor(taylor))[0]).toMatchObject({ ended: 'called_off' });

    const other = await app.onboardedUser('Other', ['basketball']);
    const started = await createRequest(app.deps, other, {
      activity: 'basketball',
      spots: 2,
      startsAt: TONIGHT,
      location: 'clark',
    });
    if (!started.ok) throw new Error(started.reason);
    await app.advance(4 * HOUR);
    expect(await closedFor(taylor)).toContainEqual(
      expect.objectContaining({ request_id: started.requestId, ended: 'started' }),
    );
  });

  it('shows the requester who is in and whether the group chat has started', async () => {
    const result = await createRequest(app.deps, kagan, {
      activity: 'basketball',
      spots: 2,
      startsAt: TONIGHT,
      location: 'greg',
    });
    if (!result.ok) throw new Error(result.reason);
    await app.worker.runUntilIdle();
    const mine = async () =>
      ((await buildState(app.deps, kagan)).my_games as Record<string, unknown>[])[0];

    expect(await mine()).toMatchObject({ who_is_in: [], group_chat_started: false });
    await respondToInvite(app.deps, sam, result.requestId, true);
    await app.worker.runUntilIdle();
    expect(await mine()).toMatchObject({
      role: 'organizer',
      who_is_in: ['Sam'],
      spots_left: 1,
      group_chat_started: true,
    });
  });

  it("shows a player the games they're in, full or not, until they start", async () => {
    const requestId = await kaganAsks();
    await respondToInvite(app.deps, sam, requestId, true);
    await app.worker.runUntilIdle();
    const games = async (user: User) =>
      (await buildState(app.deps, user)).my_games as Record<string, unknown>[];

    // Kagan's game for one filled with Sam: both still see it.
    expect(await games(sam)).toEqual([
      expect.objectContaining({
        request_id: requestId,
        role: 'player',
        organizer: 'Kagan',
        who_is_in: ['Sam'],
        still_looking: false,
        location: 'greg',
      }),
    ]);
    expect((await games(kagan))[0]).toMatchObject({ role: 'organizer', still_looking: false });

    // Gone once it has started.
    app.clock.advance(4 * HOUR + 1);
    expect(await games(sam)).toEqual([]);
  });

  it('leaves out invites the person answered, and ones from over a day ago', async () => {
    const requestId = await kaganAsks();
    await respondToInvite(app.deps, taylor, requestId, false);
    await respondToInvite(app.deps, sam, requestId, true);
    await app.worker.runUntilIdle();
    expect(await closedFor(taylor)).toEqual([]);
    expect(await closedFor(sam)).toEqual([]);

    const later = await app.onboardedUser('Max', ['basketball']);
    const second = await createRequest(app.deps, later, {
      activity: 'basketball',
      spots: 1,
      startsAt: new Date(TONIGHT.getTime() + HOUR),
      location: 'rec',
    });
    if (!second.ok) throw new Error(second.reason);
    await app.worker.runUntilIdle();
    await respondToInvite(app.deps, kagan, second.requestId, true);
    await app.worker.runUntilIdle();
    expect(await closedFor(taylor)).toHaveLength(1);

    await app.advance(25 * HOUR);
    expect(await closedFor(taylor)).toEqual([]);
  });
});
