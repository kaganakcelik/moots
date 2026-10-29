import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { receiveInbound } from '../../src/app/inbox.js';
import { createRequest } from '../../src/app/requests.js';
import type { InboundPayload } from '../../src/app/jobs.js';
import { createTestApp, HOUR, START, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';
const LINE = '+15125559999';

const inbound = (eventId: string, text: string, line: string | null = LINE): InboundPayload => ({
  pollVote: null,
  phone: PHONE,
  text,
  isGroup: false,
  eventId,
  line,
  reaction: null,
});

describe('inbox', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp();
    app.agent.script = () => Promise.resolve({ messages: ['hey'], followUpLevel: 0 });
  });
  afterEach(() => app.close());

  it('saves a text and replies to it from the line it arrived on', async () => {
    expect(await receiveInbound(app.deps, inbound('evt-1', 'hello moots'), {})).toBe(true);
    await app.worker.runUntilIdle();

    expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
    expect(app.messaging.texts[0]!.line).toBe(LINE);
    expect((await app.deps.store.users.findByPhone(PHONE))?.linePhone).toBe(LINE);
  });

  it('stores nothing from a group chat and does not reply', async () => {
    const groupMessage = { ...inbound('evt-group', 'see yall at 7'), isGroup: true };
    expect(await receiveInbound(app.deps, groupMessage, {})).toBe(false);
    await app.worker.runUntilIdle();

    // Not in the inbox: saving the same id now succeeds as if it were new.
    expect(await app.deps.store.inbox.insertIfNew('evt-group', {}, app.clock.now())).toBe(true);
    // No job was queued, no user record or message was created, and nothing was sent.
    expect(await app.deps.store.users.findByPhone(PHONE)).toBeNull();
    expect(app.messaging.texts).toHaveLength(0);
  });

  it('shows typing while the AI writes, then clears it', async () => {
    await receiveInbound(app.deps, inbound('evt-t', 'hello'), {});
    await app.worker.runUntilIdle();
    expect(app.messaging.typing).toEqual([
      { to: PHONE, typing: true },
      { to: PHONE, typing: false },
    ]);
  });

  it('still replies if the typing indicator fails', async () => {
    app.messaging.setTyping = () => Promise.reject(new Error('provider down'));
    await receiveInbound(app.deps, inbound('evt-tf', 'hello'), {});
    await app.worker.runUntilIdle();
    expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
  });

  describe('chat background', () => {
    it('is set on their chat after the first reply, once', async () => {
      await receiveInbound(app.deps, inbound('evt-b1', 'hello'), {});
      await receiveInbound(app.deps, inbound('evt-b2', 'hello again'), {});
      await app.worker.runUntilIdle();
      expect(app.messaging.backgrounds).toEqual([{ to: PHONE, preset: 'skyHaze' }]);
      expect((await app.deps.store.users.findByPhone(PHONE))?.chatBackground).toBe('skyHaze');
    });

    it('is set again when the setting changes, and not at all when it is off', async () => {
      await receiveInbound(app.deps, inbound('evt-b1', 'hello'), {});
      await app.worker.runUntilIdle();
      app.deps.settings.chatBackground = 'auroraPurple';
      await receiveInbound(app.deps, inbound('evt-b2', 'hello'), {});
      await app.worker.runUntilIdle();
      app.deps.settings.chatBackground = null;
      await receiveInbound(app.deps, inbound('evt-b3', 'hello'), {});
      await app.worker.runUntilIdle();
      expect(app.messaging.backgrounds.map((b) => b.preset)).toEqual(['skyHaze', 'auroraPurple']);
    });

    it('is tried again on the next text if it fails, without holding up the reply', async () => {
      const setChatBackground = app.messaging.setChatBackground.bind(app.messaging);
      app.messaging.setChatBackground = () => Promise.reject(new Error('provider down'));
      await receiveInbound(app.deps, inbound('evt-b1', 'hello'), {});
      await app.worker.runUntilIdle();
      expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
      expect((await app.deps.store.users.findByPhone(PHONE))?.chatBackground).toBeNull();

      app.messaging.setChatBackground = setChatBackground;
      await receiveInbound(app.deps, inbound('evt-b2', 'hello'), {});
      await app.worker.runUntilIdle();
      expect(app.messaging.backgrounds).toEqual([{ to: PHONE, preset: 'skyHaze' }]);
    });
  });

  it('drops a second delivery of the same event', async () => {
    await receiveInbound(app.deps, inbound('evt-1', 'hello'), {});
    expect(await receiveInbound(app.deps, inbound('evt-1', 'hello'), {})).toBe(false);
    await app.worker.runUntilIdle();

    expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
  });

  it('follows a person to a new line, and keeps the old one when none is given', async () => {
    await receiveInbound(app.deps, inbound('evt-1', 'hi', LINE), {});
    await receiveInbound(app.deps, inbound('evt-2', 'hi again', '+15125558888'), {});
    await receiveInbound(app.deps, inbound('evt-3', 'still here', null), {});
    await app.worker.runUntilIdle();

    expect((await app.deps.store.users.findByPhone(PHONE))?.linePhone).toBe('+15125558888');
  });
});

describe('tapbacks', () => {
  let app: TestApp;
  let turns: string[];

  beforeEach(async () => {
    app = await createTestApp();
    turns = [];
    app.agent.script = (turn) => {
      if (turn.trigger.kind === 'inbound') turns.push(turn.trigger.text);
      return Promise.resolve({ messages: ['ok'], followUpLevel: 0 });
    };
  });
  afterEach(() => app.close());

  /** Sam's game for one, with Kagan invited. Returns Kagan and the invite text. */
  const kaganInvited = async () => {
    const sam = await app.onboardedUser('Sam', ['basketball']);
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    const result = await createRequest(app.deps, sam, {
      activity: 'basketball',
      spots: 1,
      startsAt: new Date(START.getTime() + 4 * HOUR),
      location: 'greg',
    });
    if (!result.ok) throw new Error(result.reason);
    await app.worker.runUntilIdle();
    return { kagan, sam, invite: app.messaging.lastTextTo(kagan.phone)! };
  };

  const tapback = (phone: string, eventId: string, targetText: string): InboundPayload => ({
    phone,
    text: `(reacted 👍 to "${targetText.slice(0, 80)}")`,
    isGroup: false,
    eventId,
    line: null,
    pollVote: null,
    reaction: { targetId: null, targetText },
  });

  it('hands a tapback on an invite to the AI as an answer', async () => {
    const { kagan, invite } = await kaganInvited();
    await receiveInbound(app.deps, tapback(kagan.phone, 'evt-1', invite), {});
    await app.worker.runUntilIdle();
    expect(turns).toHaveLength(1);
    expect(turns[0]).toContain('reacted 👍');
  });

  it('ignores a tapback on anything else, like moots\' "on it"', async () => {
    const { sam } = await kaganInvited();
    // Sam hearts moots' confirmation of their own request.
    await receiveInbound(
      app.deps,
      tapback(sam.phone, 'evt-2', 'on it, asking around now for 1 person to hoop at greg.'),
      {},
    );
    await app.worker.runUntilIdle();
    expect(turns).toHaveLength(0);
    expect(app.messaging.textsTo(sam.phone)).toHaveLength(0);
    expect((await app.deps.store.requests.listOpenByRequester(sam.id)).length).toBe(1);
  });

  it('matches the invite by its message id when the provider gives one', async () => {
    const { kagan } = await kaganInvited();
    const sent = (await app.deps.store.messages.recent(kagan.id, 5)).find(
      (m) => m.kind === 'invite',
    )!;
    await receiveInbound(
      app.deps,
      {
        ...tapback(kagan.phone, 'evt-3', ''),
        reaction: { targetId: sent.providerMessageId, targetText: null },
      },
      {},
    );
    await app.worker.runUntilIdle();
    expect(turns).toHaveLength(1);
  });
});
