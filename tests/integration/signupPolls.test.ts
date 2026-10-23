import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as copy from '../../src/app/copy.js';
import { conversationLock, JOB_KINDS } from '../../src/app/jobs.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, MINUTE, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';
const SETTLE = 4_000;

describe('the signup polls', () => {
  let app: TestApp;
  let turns: number;

  beforeEach(async () => {
    app = await createTestApp();
    turns = 0;
    // Plays the AI: saves a name when there is no name yet, otherwise just replies.
    app.agent.script = async (turn, tool) => {
      turns++;
      const profile = turn.state.profile as { first_name: string | null };
      if (!profile.first_name && turn.trigger.kind === 'inbound') {
        await tool('set_name', { first_name: turn.trigger.text });
        return { messages: ['nice to meet you. tap what you’re down for below'], followUpLevel: 1 };
      }
      return { messages: ['ok'], followUpLevel: 0 };
    };
  });
  afterEach(() => app.close());

  const user = async (): Promise<User> => (await app.deps.store.users.findByPhone(PHONE))!;
  /** Name, then the gender poll answered; returns the interests poll that follows. */
  const signUp = async () => {
    // The stand-in AI takes a first text with no name yet as the name.
    await app.text(PHONE, 'kagan');
    const genderPoll = app.messaging.lastPollTo(PHONE)!;
    await tap(genderPoll.id, 'male, anyone');
    await app.advance(SETTLE + 1000);
    return app.messaging.lastPollTo(PHONE)!;
  };
  /** Delivers one tap on a poll, as Photon reports it, and runs what it sets off. */
  const tap = async (pollId: string, option: string, selected = true) => {
    await app.deps.store.jobs.enqueue({
      kind: JOB_KINDS.inbound,
      payload: {
        phone: PHONE,
        text: `(${selected ? 'tapped' : 'untapped'} "${option}" in the poll)`,
        isGroup: false,
        eventId: randomUUID(),
        line: null,
        reaction: null,
        pollVote: { pollId, option, selected },
      },
      runAt: app.clock.now(),
      lockKey: conversationLock(PHONE),
    });
    await app.worker.runUntilIdle();
  };

  it('asks who they want to meet right after the reply to their name, once', async () => {
    await app.text(PHONE, 'kagan');
    expect(app.messaging.polls).toHaveLength(1);
    expect(app.messaging.lastPollTo(PHONE)).toMatchObject({
      title: copy.GENDER_POLL_TITLE,
      options: [
        'male, anyone',
        'male, guys only',
        'female, anyone',
        'female, girls only',
        'other / rather not say',
      ],
    });
    const history = await app.deps.store.messages.recent((await user()).id, 10);
    expect(history.at(-1)!.body).toContain('(poll)');
    expect(history.at(-2)!.body).toContain('nice to meet you');

    await app.text(PHONE, 'wait what is this');
    expect(app.messaging.polls).toHaveLength(1);
  });

  it('saves the last gender option tapped, then sends the interests poll', async () => {
    await app.text(PHONE, 'kagan');
    const genderPoll = app.messaging.lastPollTo(PHONE)!;
    await tap(genderPoll.id, 'male, anyone');
    await tap(genderPoll.id, 'female, girls only');
    await app.advance(SETTLE + 1000);

    expect(await user()).toMatchObject({
      gender: 'female',
      genderPreference: 'same',
      onboardingStep: 'awaiting_interests',
    });
    expect(app.messaging.lastTextTo(PHONE)).toBe(copy.INTERESTS_LEAD_IN);
    expect(app.messaging.lastPollTo(PHONE)).toMatchObject({
      title: copy.POLL_TITLE,
      options: ['sports', 'hanging out', 'studying', 'other'],
    });
  });

  it('waits when the gender option is untapped, and saves "rather not say" as mixed', async () => {
    await app.text(PHONE, 'kagan');
    const genderPoll = app.messaging.lastPollTo(PHONE)!;
    await tap(genderPoll.id, 'female, anyone');
    await tap(genderPoll.id, 'female, anyone', false);
    await app.advance(SETTLE + 1000);
    expect((await user()).onboardingStep).toBe('awaiting_gender');

    await tap(genderPoll.id, 'other / rather not say');
    await app.advance(SETTLE + 1000);
    expect(await user()).toMatchObject({ gender: 'undisclosed', genderPreference: 'any' });
  });

  it('sends the interests poll after a typed gender answer too', async () => {
    app.agent.script = async (turn, tool) => {
      const profile = turn.state.profile as { first_name: string | null };
      if (!profile.first_name) await tool('set_name', { first_name: 'Kagan' });
      else await tool('set_gender', { gender: 'male', preference: 'any' });
      return { messages: ['ok'], followUpLevel: 0 };
    };
    await app.text(PHONE, 'kagan');
    await app.text(PHONE, 'guy, doesnt matter');
    expect(app.messaging.lastPollTo(PHONE)!.title).toBe(copy.POLL_TITLE);
  });

  it('saves the taps once they stop, without the AI, and finishes signup', async () => {
    const poll = await signUp();
    const turnsBefore = turns;
    await tap(poll.id, 'sports');
    await tap(poll.id, 'hanging out');
    await tap(poll.id, 'studying');
    await tap(poll.id, 'studying', false);
    expect((await user()).onboardingStep).toBe('awaiting_interests');

    await app.advance(SETTLE + 1000);
    expect(turns).toBe(turnsBefore);
    expect(await user()).toMatchObject({ onboardingStep: 'active' });
    expect((await app.deps.store.users.getInterests((await user()).id)).categories).toEqual([
      'sports',
      'hanging_out',
    ]);
    expect(app.messaging.lastTextTo(PHONE)).toBe(copy.USAGE_EXAMPLE);
  });

  it('moves on 4 seconds after the first tap, counting taps in between, and later ones too', async () => {
    const poll = await signUp();
    await tap(poll.id, 'sports');
    await app.advance(2000);
    await tap(poll.id, 'studying');
    await app.advance(2500);
    expect((await user()).onboardingStep).toBe('active');
    expect((await app.deps.store.users.getInterests((await user()).id)).categories).toEqual([
      'sports',
      'studying',
    ]);
    const sent = app.messaging.texts.length;

    // A tap after signup finished still counts, quietly.
    await app.advance(10_000);
    await tap(poll.id, 'hanging out');
    await app.advance(SETTLE + 500);
    expect((await app.deps.store.users.getInterests((await user()).id)).categories).toEqual([
      'sports',
      'hanging_out',
      'studying',
    ]);
    expect(app.messaging.texts).toHaveLength(sent);
  });

  it('keeps the gender option still checked when another is untapped', async () => {
    await app.text(PHONE, 'kagan');
    const genderPoll = app.messaging.lastPollTo(PHONE)!;
    // What a real tester did: three taps, then untapping both female options.
    await tap(genderPoll.id, 'female, girls only');
    await tap(genderPoll.id, 'male, anyone');
    await tap(genderPoll.id, 'female, anyone');
    await tap(genderPoll.id, 'female, girls only', false);
    await tap(genderPoll.id, 'female, anyone', false);
    await app.advance(SETTLE + 500);
    expect(await user()).toMatchObject({ gender: 'male', genderPreference: 'any' });
  });

  it('shows the typing bubble after the first tap', async () => {
    await app.text(PHONE, 'kagan');
    app.messaging.typing.length = 0;
    await tap(app.messaging.lastPollTo(PHONE)!.id, 'male, anyone');
    expect(app.messaging.typing[0]).toEqual({ to: PHONE, typing: true });
  });

  it('saves pending taps before the AI handles a typed text', async () => {
    await app.text(PHONE, 'kagan');
    await tap(app.messaging.lastPollTo(PHONE)!.id, 'female, anyone');
    // Typed before the 4 seconds are up: the tap is saved first.
    await app.text(PHONE, 'hello?');
    expect(await user()).toMatchObject({ gender: 'female', onboardingStep: 'awaiting_interests' });
    expect(app.messaging.lastPollTo(PHONE)!.title).toBe(copy.POLL_TITLE);
  });

  it('asks what "other" is, after the usage example', async () => {
    const poll = await signUp();
    await tap(poll.id, 'other');
    await app.advance(SETTLE + 1000);
    expect(app.messaging.textsTo(PHONE).slice(-2)).toEqual([
      copy.USAGE_EXAMPLE,
      copy.WHAT_IS_OTHER,
    ]);
  });

  it('asks about a request made before signing up instead of the usage example', async () => {
    const poll = await signUp();
    await app.deps.store.users.update((await user()).id, {
      pendingRequest: 'need 2 for hoops at 7',
      pendingRequestAt: app.clock.now(),
    });
    await tap(poll.id, 'sports');
    await app.advance(SETTLE + 1000);
    expect(app.messaging.lastTextTo(PHONE)).toBe(copy.stillWantIt('need 2 for hoops at 7'));
  });

  it('ignores taps on any other poll, and untapping everything saves nothing', async () => {
    const poll = await signUp();
    await tap('SOME-OLD-POLL', 'sports');
    await tap(poll.id, 'sports');
    await tap(poll.id, 'sports', false);
    await app.advance(SETTLE + 1000);
    expect((await user()).onboardingStep).toBe('awaiting_interests');
  });

  it('updates interests quietly when someone taps again after signup', async () => {
    const poll = await signUp();
    await tap(poll.id, 'sports');
    await app.advance(SETTLE + 1000);
    const sent = app.messaging.texts.length;

    await app.advance(10 * MINUTE);
    await tap(poll.id, 'studying');
    await app.advance(SETTLE + 1000);
    expect((await app.deps.store.users.getInterests((await user()).id)).categories).toEqual([
      'sports',
      'studying',
    ]);
    expect(app.messaging.texts).toHaveLength(sent);
  });
});
