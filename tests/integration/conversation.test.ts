import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequest } from '../../src/app/requests.js';
import type { AgentTurn } from '../../src/ports/services.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';

describe('conversation', () => {
  let app: TestApp;
  beforeEach(async () => (app = await createTestApp()));
  afterEach(() => app.close());

  /** Makes the scripted "AI" answer every turn with one fixed text. */
  const alwaysReply = (body: string, followUpLevel: 0 | 1 | 2) => {
    app.agent.script = () => Promise.resolve({ messages: [body], followUpLevel });
  };

  it('creates a record on the first text and shows the agent the conversation', async () => {
    const turns: AgentTurn[] = [];
    app.agent.script = (turn) => {
      turns.push(turn);
      return Promise.resolve({ messages: ["hey, i'm moots. what's your name?"], followUpLevel: 1 });
    };

    await app.text(PHONE, 'hey moots');

    const user = await app.deps.store.users.findByPhone(PHONE);
    expect(user).toMatchObject({ onboardingStep: 'awaiting_name', firstName: null });
    expect(app.messaging.textsTo(PHONE)).toEqual(["hey, i'm moots. what's your name?"]);
    expect(turns[0]!.trigger).toEqual({ kind: 'inbound', text: 'hey moots' });
    expect(turns[0]!.transcript.map((l) => [l.from, l.body])).toEqual([['user', 'hey moots']]);
    expect(turns[0]!.state).toMatchObject({ profile: { onboarding_step: 'awaiting_name' } });
  });

  it('lets the agent change state through tools, with code enforcing the rules', async () => {
    const results: unknown[] = [];
    app.agent.script = async (_turn, tool) => {
      results.push(await tool('set_name', { first_name: 'Kagan' }));
      results.push(await tool('submit_email', { email: 'kagan@gmail.com' }));
      results.push(await tool('create_request', { activity: 'basketball' }));
      results.push(await tool('text_everyone', { body: 'hi' }));
      return { messages: ['ok'], followUpLevel: 0 };
    };

    await app.text(PHONE, 'im kagan, kagan@gmail.com');

    expect(results[0]).toMatchObject({ ok: true, firstName: 'Kagan' });
    expect(results[1]).toEqual({ ok: false, reason: 'not_ut' });
    expect(results[2]).toMatchObject({ ok: false, reason: 'invalid_input' });
    expect(results[3]).toEqual({ ok: false, reason: 'unknown_tool' });
    expect((await app.deps.store.users.findByPhone(PHONE))!.firstName).toBe('Kagan');
  });

  it('ignores messages in group chats', async () => {
    alwaysReply('should not be sent', 0);
    await app.text(PHONE, 'anyone here?', true);
    expect(app.messaging.texts).toHaveLength(0);
  });

  it('apologizes and flags a human when the agent fails', async () => {
    app.agent.script = () => Promise.reject(new Error('model unavailable'));
    await app.text(PHONE, 'hello');
    expect(app.messaging.textsTo(PHONE)).toEqual([
      'my bad, something broke on my end. try that again in a sec?',
    ]);
    expect((await app.deps.store.flags.listOpen())[0]).toMatchObject({ reason: 'agent failure' });
  });

  describe('opt-out', () => {
    it('stops on STOP without involving the agent, and resumes on the next text', async () => {
      let agentRuns = 0;
      app.agent.script = () => {
        agentRuns++;
        return Promise.resolve({ messages: ['welcome back'], followUpLevel: 0 });
      };

      await app.text(PHONE, 'Stop.');
      expect(agentRuns).toBe(0);
      expect(app.messaging.textsTo(PHONE)).toEqual([
        "done, you won't hear from me again. text me anytime to come back.",
      ]);
      expect((await app.deps.store.users.findByPhone(PHONE))!.optedOutAt).not.toBeNull();

      await app.text(PHONE, 'actually im back');
      expect(agentRuns).toBe(1);
      expect((await app.deps.store.users.findByPhone(PHONE))!.optedOutAt).toBeNull();
    });

    it('tells the AI when a text brings someone back, and only then', async () => {
      const returning: (boolean | undefined)[] = [];
      app.agent.script = (turn) => {
        if (turn.trigger.kind === 'inbound') returning.push(turn.trigger.returning);
        return Promise.resolve({ messages: ['hey'], followUpLevel: 0 });
      };
      await app.text(PHONE, 'hi');
      await app.text(PHONE, 'STOP');
      await app.text(PHONE, 'hello?');
      await app.text(PHONE, 'need 2 for hoops');
      expect(returning).toEqual([undefined, true, undefined]);
    });
  });

  describe('follow-up levels', () => {
    /** Counts nudge turns and answers them with a recognizable text. */
    const scriptWithNudge = (level: 0 | 1 | 2) => {
      app.agent.script = (turn) =>
        Promise.resolve(
          turn.trigger.kind === 'nudge'
            ? { messages: ['still there?'], followUpLevel: 2 }
            : { messages: ['a question?'], followUpLevel: level },
        );
    };
    const nudges = () => app.messaging.textsTo(PHONE).filter((t) => t === 'still there?');

    it('level 0 never nudges', async () => {
      scriptWithNudge(0);
      await app.text(PHONE, 'hi');
      await app.advance(48 * HOUR);
      expect(nudges()).toHaveLength(0);
    });

    it('level 1 nudges once after 6 hours', async () => {
      scriptWithNudge(1);
      await app.text(PHONE, 'hi'); // 3pm
      await app.advance(6 * HOUR - MINUTE);
      expect(nudges()).toHaveLength(0);
      await app.advance(MINUTE); // 9pm
      expect(nudges()).toHaveLength(1);
      // The nudge itself is never nudged, whatever level the agent gave it.
      await app.advance(48 * HOUR);
      expect(nudges()).toHaveLength(1);
    });

    it('level 2 nudges after 15 minutes', async () => {
      scriptWithNudge(2);
      await app.text(PHONE, 'hi');
      await app.advance(14 * MINUTE);
      expect(nudges()).toHaveLength(0);
      await app.advance(MINUTE);
      expect(nudges()).toHaveLength(1);
    });

    it('a reply cancels the nudge', async () => {
      scriptWithNudge(2);
      await app.text(PHONE, 'hi');
      await app.advance(5 * MINUTE);
      // The reply gets a level 0 answer, so nothing new is scheduled either.
      app.agent.script = () => Promise.resolve({ messages: ['got it'], followUpLevel: 0 });
      await app.text(PHONE, 'here you go');
      await app.advance(HOUR);
      expect(app.messaging.textsTo(PHONE)).toEqual(['a question?', 'got it']);
    });

    it('holds a nudge that falls overnight until 8am', async () => {
      scriptWithNudge(1);
      app.clock.set(new Date('2026-10-13T02:00:00Z')); // 9pm Monday
      await app.text(PHONE, 'hi');

      app.clock.set(new Date('2026-10-13T12:59:00Z')); // 7:59am Tuesday
      await app.worker.runUntilIdle();
      expect(nudges()).toHaveLength(0);

      await app.advance(MINUTE); // 8:00am
      expect(nudges()).toHaveLength(1);
    });

    it('shortens a level 2 nudge when the user has a request closing soon', async () => {
      const kagan = await app.onboardedUser('Kagan', ['basketball']);
      // Enough people that waves are still going when the nudge is due; an
      // "asked everyone" text to Kagan would replace the pending nudge.
      for (const name of ['Sam', 'Alex', 'Jo', 'Max', 'Eli', 'Ava']) {
        await app.onboardedUser(name, ['basketball']);
      }
      // Starts in 55 minutes, which is when it stops looking.
      await createRequest(app.deps, kagan, {
        activity: 'basketball',
        spots: 1,
        startsAt: new Date(START.getTime() + 55 * MINUTE),
        location: 'greg',
      });
      app.agent.script = (turn) =>
        Promise.resolve(
          turn.trigger.kind === 'nudge'
            ? { messages: ['still there?'], followUpLevel: 0 }
            : { messages: ['indoor or outdoor?'], followUpLevel: 2 },
        );

      await app.text(kagan.phone, 'also bring a ball');
      const kaganNudges = () =>
        app.messaging.textsTo(kagan.phone).filter((t) => t === 'still there?');

      // A quarter of the 55 minutes left, not the usual 15.
      await app.advance(13 * MINUTE);
      expect(kaganNudges()).toHaveLength(0);
      await app.advance(MINUTE);
      expect(kaganNudges()).toHaveLength(1);
    });

    it('puts the follow-up level on the last text of a multi-text reply', async () => {
      app.agent.script = () =>
        Promise.resolve({ messages: ['first', 'second?'], followUpLevel: 1 });
      await app.text(PHONE, 'hi');
      const user = (await app.deps.store.users.findByPhone(PHONE))!;
      const sent = (await app.deps.store.messages.recent(user.id, 10)).filter(
        (m) => m.direction === 'outbound',
      );
      expect(sent.map((m) => [m.body, m.followUpLevel])).toEqual([
        ['first', 0],
        ['second?', 1],
      ]);
    });
  });
});
