import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as copy from '../../src/app/copy.js';
import { conversationLock, JOB_KINDS } from '../../src/app/jobs.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, MINUTE, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';
const SETTLE = 4_000;

describe('signup questions after the name', () => {
  let app: TestApp;
  let turns: number;

  beforeEach(async () => {
    app = await createTestApp();
    turns = 0;
    // Plays the AI through signup: name, gender, preference, as the prompt says.
    app.agent.script = async (turn, tool) => {
      turns++;
      const profile = turn.state.profile as {
        first_name: string | null;
        onboarding_step: string;
        gender: string | null;
      };
      const text = turn.trigger.kind === 'inbound' ? turn.trigger.text : '';
      if (!profile.first_name && turn.trigger.kind === 'inbound') {
        const r = (await tool('set_name', { first_name: text })) as { gender_question: string };
        return { messages: [r.gender_question], followUpLevel: 1 };
      }
      if (profile.onboarding_step === 'awaiting_gender') {
        const gender = /rather/.test(text) ? 'undisclosed' : /girl/.test(text) ? 'female' : 'male';
        const r = (await tool('set_gender', { gender, preference: null })) as {
          preference_question?: string;
        };
        return { messages: [r.preference_question ?? 'got it. tap below'], followUpLevel: 1 };
      }
      if (profile.onboarding_step === 'awaiting_gender_preference') {
        const preference = /just/.test(text) ? 'same' : 'any';
        await tool('set_gender', { gender: profile.gender, preference });
        return { messages: ['got it. tap below'], followUpLevel: 1 };
      }
      return { messages: ['ok'], followUpLevel: 0 };
    };
  });
  afterEach(() => app.close());

  const user = async (): Promise<User> => (await app.deps.store.users.findByPhone(PHONE))!;
  /** Name and gender questions answered in text; returns the interests poll that follows. */
  const signUp = async () => {
    // The stand-in AI takes a first text with no name yet as the name.
    await app.text(PHONE, 'kagan');
    await app.text(PHONE, 'male');
    await app.text(PHONE, 'anyone');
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

  it('asks gender in text after the name, one option per line, with no poll yet', async () => {
    await app.text(PHONE, 'kagan');
    expect(app.messaging.lastTextTo(PHONE)).toBe(
      'nice to meet you kagan. text me your gender:\n- male\n- female\n- other\n- rather not say',
    );
    expect(app.messaging.polls).toHaveLength(0);
  });

  it('asks a girl whether just girls or anyone, then sends the interests poll', async () => {
    await app.text(PHONE, 'kagan');
    await app.text(PHONE, 'girl');
    expect(app.messaging.lastTextTo(PHONE)).toBe(
      'would you rather do stuff with:\n- just girls\n- anyone',
    );
    expect(app.messaging.polls).toHaveLength(0);

    await app.text(PHONE, 'just girls');
    expect(await user()).toMatchObject({
      gender: 'female',
      genderPreference: 'same',
      onboardingStep: 'awaiting_interests',
    });
    expect(app.messaging.lastPollTo(PHONE)!.title).toBe(copy.POLL_TITLE);
  });

  it('skips the second question for rather not say, and counts it as anyone', async () => {
    await app.text(PHONE, 'kagan');
    await app.text(PHONE, 'rather not say');
    expect(await user()).toMatchObject({
      gender: 'undisclosed',
      genderPreference: 'any',
      onboardingStep: 'awaiting_interests',
    });
    expect(app.messaging.textsTo(PHONE).join(' ')).not.toContain('would you rather');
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

  it('shows the typing bubble after the first tap', async () => {
    const poll = await signUp();
    app.messaging.typing.length = 0;
    await tap(poll.id, 'sports');
    expect(app.messaging.typing[0]).toEqual({ to: PHONE, typing: true });
  });

  it('saves pending taps before the AI handles a typed text', async () => {
    const poll = await signUp();
    await tap(poll.id, 'sports');
    // Typed before the 4 seconds are up: the tap is saved first.
    await app.text(PHONE, 'hello?');
    expect((await user()).onboardingStep).toBe('active');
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
