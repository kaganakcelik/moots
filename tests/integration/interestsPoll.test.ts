import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as copy from '../../src/app/copy.js';
import { conversationLock, JOB_KINDS } from '../../src/app/jobs.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, MINUTE, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';
const SETTLE = 30_000;

describe('the interests poll at signup', () => {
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
  const signUp = async () => {
    // The stand-in AI takes a first text with no name yet as the name.
    await app.text(PHONE, 'kagan');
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

  it('is sent once, right after the reply to their name', async () => {
    const poll = await signUp();
    expect(poll).toMatchObject({
      title: copy.POLL_TITLE,
      options: ['sports', 'hanging out', 'studying', 'other'],
    });
    const history = await app.deps.store.messages.recent((await user()).id, 10);
    expect(history.at(-1)!.body).toContain('(poll)');
    expect(history.at(-2)!.body).toContain('nice to meet you');

    await app.text(PHONE, 'wait what is this');
    expect(app.messaging.polls).toHaveLength(1);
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

  it('waits for the last tap, however spread out', async () => {
    const poll = await signUp();
    await tap(poll.id, 'sports');
    await app.advance(SETTLE - 5000);
    await tap(poll.id, 'studying');
    await app.advance(SETTLE - 5000);
    expect((await user()).onboardingStep).toBe('awaiting_interests');
    await app.advance(10_000);
    expect((await user()).onboardingStep).toBe('active');
    expect(app.messaging.textsTo(PHONE).filter((t) => t === copy.USAGE_EXAMPLE)).toHaveLength(1);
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
