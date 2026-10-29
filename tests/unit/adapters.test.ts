import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { AnthropicAgent } from '../../src/adapters/anthropic/agent.js';
import { silentLogger } from '../../src/adapters/fakes/index.js';
import {
  PhotonMessaging,
  type PhotonTransport,
  SIMULATED_GROUP_MESSAGE_PREFIX,
  SIMULATED_GROUP_PREFIX,
} from '../../src/adapters/photon/client.js';
import { markRead, parsePhotonInbound } from '../../src/adapters/photon/inbound.js';
import { renderTurn, SYSTEM_PROMPT } from '../../src/agent/prompt.js';
import type { AgentTurn } from '../../src/ports/services.js';

const turn: AgentTurn = {
  now: new Date('2026-10-12T23:05:00Z'),
  state: { profile: { first_name: 'Kagan', onboarding_step: 'active' } },
  transcript: [
    { from: 'moots', body: "you're set.", at: new Date('2026-10-12T22:00:00Z') },
    { from: 'user', body: 'need 2 to hoop tn', at: new Date('2026-10-12T23:05:00Z') },
  ],
  trigger: { kind: 'inbound', text: 'need 2 to hoop tn' },
};

/** Builds a stand-in for the SDK client that replays canned responses. */
function fakeClient(responses: unknown[]) {
  const requests: Anthropic.MessageCreateParams[] = [];
  const client = {
    messages: {
      create: (params: Anthropic.MessageCreateParams) => {
        // Snapshot the messages: the adapter keeps appending to the same array.
        requests.push({ ...params, messages: structuredClone(params.messages) });
        return Promise.resolve(responses[requests.length - 1]);
      },
    },
  } as unknown as Pick<Anthropic, 'messages'>;
  return { client, requests };
}

const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0 };

const toolUse = (...calls: [id: string, name: string, input: unknown][]) => ({
  stop_reason: 'tool_use',
  usage,
  content: calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input })),
});

const agentWith = (client: Pick<Anthropic, 'messages'>) =>
  new AnthropicAgent({
    model: 'claude-haiku-5-5',
    timeZone: 'America/Chicago',
    log: silentLogger,
    client,
  });

describe('AnthropicAgent', () => {
  it('runs requested tools, returns their results, and reads the reply', async () => {
    const { client, requests } = fakeClient([
      toolUse(
        ['call-1', 'set_name', { first_name: 'Sam' }],
        ['call-2', 'submit_email', { email: 's@utexas.edu' }],
      ),
      toolUse([
        'call-3',
        'send_reply',
        { messages: [' sent you a link, tap it '], follow_up_level: 2 },
      ]),
    ]);

    const called: string[] = [];
    const reply = await agentWith(client).runTurn(turn, (name) => {
      called.push(name);
      return Promise.resolve({ ok: true });
    });

    // send_reply ends the turn inside the adapter; the application never sees it.
    expect(called).toEqual(['set_name', 'submit_email']);
    expect(reply).toEqual({ messages: ['sent you a link, tap it'], followUpLevel: 2 });

    // Both tool results go back together, in one user message.
    const followUp = requests[1]!.messages.at(-1)!;
    expect(followUp.role).toBe('user');
    expect(followUp.content).toEqual([
      { type: 'tool_result', tool_use_id: 'call-1', content: '{"ok":true}' },
      { type: 'tool_result', tool_use_id: 'call-2', content: '{"ok":true}' },
    ]);
    expect(requests[0]!.model).toBe('claude-haiku-5-5');
  });

  it('refuses a reply written alongside other tool calls, then accepts the rewrite', async () => {
    const { client, requests } = fakeClient([
      // The reply here was written before opt_out had a result.
      toolUse(
        ['call-1', 'opt_out', {}],
        ['call-2', 'send_reply', { messages: ["you're opted out"], follow_up_level: 0 }],
      ),
      toolUse(['call-3', 'send_reply', { messages: ['done, opted out'], follow_up_level: 0 }]),
    ]);

    const called: string[] = [];
    const reply = await agentWith(client).runTurn(turn, (name) => {
      called.push(name);
      return Promise.resolve({ ok: true });
    });

    expect(called).toEqual(['opt_out']);
    expect(reply.messages).toEqual(['done, opted out']);
    const results = requests[1]!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
    expect(results[1]).toMatchObject({ tool_use_id: 'call-2', is_error: true });
  });

  it('sends plain text when the model answers without send_reply', async () => {
    const question = {
      stop_reason: 'end_turn',
      usage,
      content: [{ type: 'text', text: 'what time?' }],
    };
    const statement = {
      stop_reason: 'end_turn',
      usage,
      content: [{ type: 'text', text: 'all good' }],
    };

    expect(
      await agentWith(fakeClient([question]).client).runTurn(turn, () => Promise.resolve({})),
    ).toEqual({ messages: ['what time?'], followUpLevel: 1 });
    expect(
      await agentWith(fakeClient([statement]).client).runTurn(turn, () => Promise.resolve({})),
    ).toEqual({ messages: ['all good'], followUpLevel: 0 });
  });

  it('recovers when the model stops for a tool without calling one', async () => {
    const { client, requests } = fakeClient([
      { stop_reason: 'tool_use', usage, content: [{ type: 'text', text: 'hmm' }] },
      toolUse(['r1', 'send_reply', { messages: ['hey'], follow_up_level: 0 }]),
    ]);
    const reply = await agentWith(client).runTurn(turn, () => Promise.resolve({}));

    expect(reply).toEqual({ messages: ['hey'], followUpLevel: 0 });
    // The follow-up message to the model is never empty.
    const followUp = requests[1]!.messages.at(-1)!;
    expect(followUp).toEqual({ role: 'user', content: 'Finish the turn by calling send_reply.' });
  });

  it('fails the turn when the model refuses or runs out of tokens', async () => {
    const { client } = fakeClient([{ stop_reason: 'refusal', usage, content: [] }]);
    await expect(agentWith(client).runTurn(turn, () => Promise.resolve({}))).rejects.toThrow(
      'refusal',
    );
  });

  it('gives up on a turn that never stops calling tools', async () => {
    const { client } = fakeClient(Array.from({ length: 10 }, () => toolUse(['c', 'opt_out', {}])));
    await expect(agentWith(client).runTurn(turn, () => Promise.resolve({}))).rejects.toThrow(
      'round trips',
    );
  });
});

describe('prompt', () => {
  it('keeps the system prompt free of anything that changes between requests', () => {
    // A date or id in the system prompt would silently defeat prompt caching.
    expect(SYSTEM_PROMPT).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
    expect(SYSTEM_PROMPT).toContain('basketball');
  });

  it('renders the turn with local time and shows the new message once', () => {
    const text = renderTurn(turn, 'America/Chicago');
    expect(text).toContain('<current_time>Mon 2026-10-12 18:05 local (America/Chicago, UTC-05:00)');
    expect(text).toContain("moots: you're set.");
    expect(text.match(/need 2 to hoop tn/g)).toHaveLength(1);
    expect(text).toContain('<new_message>\nneed 2 to hoop tn\n</new_message>');
  });

  it('renders a nudge turn without a new message', () => {
    const text = renderTurn({ ...turn, trigger: { kind: 'nudge' } }, 'America/Chicago');
    expect(text).toContain('<quiet>');
    expect(text).not.toContain('<new_message>');
  });
});

describe('PhotonMessaging', () => {
  /** Records what the adapter asked the SDK to do. */
  const fakeTransport = () => {
    const calls: {
      op: 'direct' | 'group' | 'add' | 'post' | 'typing' | 'remove' | 'background';
      to: string | string[];
      body: string;
      line: string | null;
    }[] = [];
    const transport: PhotonTransport = {
      sendDirect: (to, body, line) => {
        calls.push({ op: 'direct', to, body, line });
        return Promise.resolve(`msg-${calls.length}`);
      },
      sendPoll: () => Promise.resolve('poll-1'),
      createGroup: (to, body, line) => {
        calls.push({ op: 'group', to, body, line });
        return Promise.resolve('any;+;group-1');
      },
      addMember: (chatId, phone, line) => {
        calls.push({ op: 'add', to: phone, body: chatId, line });
        return Promise.resolve();
      },
      sendToGroup: (chatId, body, line) => {
        calls.push({ op: 'post', to: chatId, body, line });
        return Promise.resolve();
      },
      removeMember: (chatId, phone, line) => {
        calls.push({ op: 'remove', to: phone, body: chatId, line });
        return Promise.resolve();
      },
      setTyping: (to, typing, line) => {
        calls.push({ op: 'typing', to, body: String(typing), line });
        return Promise.resolve();
      },
      setBackground: (to, preset, line) => {
        calls.push({ op: 'background', to, body: preset, line });
        return Promise.resolve();
      },
    };
    return { calls, transport };
  };

  it('sends a text from the line the person texted', async () => {
    const { calls, transport } = fakeTransport();
    const photon = new PhotonMessaging({ transport, lineType: 'dedicated' });

    expect(await photon.sendText('+15125550100', 'hey', 'reply:1', '+15125559999')).toEqual({
      providerMessageId: 'msg-1',
    });
    expect(calls).toEqual([
      { op: 'direct', to: '+15125550100', body: 'hey', line: '+15125559999' },
    ]);
  });

  it('does not send twice when the same send is retried', async () => {
    const { calls, transport } = fakeTransport();
    const photon = new PhotonMessaging({ transport, lineType: 'dedicated' });

    await photon.sendText('+1', 'hey', 'reply:1');
    await photon.sendText('+1', 'hey', 'reply:1');
    expect(calls).toHaveLength(1);
  });

  it('creates a real group chat on a dedicated line', async () => {
    const { calls, transport } = fakeTransport();
    const photon = new PhotonMessaging({ transport, lineType: 'dedicated' });

    expect(await photon.createGroupChat(['+1', '+2'], 'moots here', 'group:9')).toBe(
      'any;+;group-1',
    );
    expect(calls).toEqual([{ op: 'group', to: ['+1', '+2'], body: 'moots here', line: null }]);
  });

  it('simulates a group chat on a shared line by texting each member', async () => {
    const { calls, transport } = fakeTransport();
    const simulated: string[][] = [];
    const photon = new PhotonMessaging({
      transport,
      lineType: 'shared',
      onSimulatedGroup: (to) => simulated.push(to),
    });

    const id = await photon.createGroupChat(['+1', '+2'], 'moots here', 'group:9');
    expect(id).toBe('simulated:group:9');
    expect(calls.map((c) => [c.op, c.to])).toEqual([
      ['direct', '+1'],
      ['direct', '+2'],
    ]);
    expect(calls[0]!.body).toBe(`${SIMULATED_GROUP_PREFIX}\n\nmoots here`);
    expect(simulated).toEqual([['+1', '+2']]);
  });

  it("shows and hides typing in the person's chat, from their line", async () => {
    const { calls, transport } = fakeTransport();
    const photon = new PhotonMessaging({ transport, lineType: 'dedicated' });
    await photon.setTyping('+1', true, '+15125559999');
    await photon.setTyping('+1', false, '+15125559999');
    expect(calls).toEqual([
      { op: 'typing', to: '+1', body: 'true', line: '+15125559999' },
      { op: 'typing', to: '+1', body: 'false', line: '+15125559999' },
    ]);
  });

  it("sets the background on the person's chat, from their line", async () => {
    const { calls, transport } = fakeTransport();
    const photon = new PhotonMessaging({ transport, lineType: 'shared' });
    await photon.setChatBackground('+1', 'skyHaze', '+15125559999');
    expect(calls).toEqual([{ op: 'background', to: '+1', body: 'skyHaze', line: '+15125559999' }]);
  });

  it('adds to and posts in a real group chat from its line', async () => {
    const { calls, transport } = fakeTransport();
    const photon = new PhotonMessaging({ transport, lineType: 'dedicated' });

    await photon.addToGroupChat('any;+;g', '+3', '+15125559999');
    await photon.sendToGroupChat('any;+;g', 'alex is in', 'joined:1', ['+1', '+3'], '+15125559999');
    await photon.sendToGroupChat('any;+;g', 'alex is in', 'joined:1', ['+1', '+3'], '+15125559999');
    expect(calls).toEqual([
      { op: 'add', to: '+3', body: 'any;+;g', line: '+15125559999' },
      { op: 'post', to: 'any;+;g', body: 'alex is in', line: '+15125559999' },
    ]);
  });

  it('simulates group changes on a shared line by texting every member', async () => {
    const { calls, transport } = fakeTransport();
    const photon = new PhotonMessaging({ transport, lineType: 'shared' });

    await photon.addToGroupChat('simulated:group:1', '+3');
    await photon.sendToGroupChat('simulated:group:1', 'alex is in', 'joined:1', ['+1', '+3']);
    expect(calls.map((c) => [c.op, c.to])).toEqual([
      ['direct', '+1'],
      ['direct', '+3'],
    ]);
    expect(calls[0]!.body).toBe(`${SIMULATED_GROUP_MESSAGE_PREFIX}\n\nalex is in`);
  });
});

describe('parsePhotonInbound', () => {
  const dm = { id: 'any;-;+15125550100', type: 'dm' as const, phone: '+15125559999' };
  const message = (content: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id: 'spc-msg-1',
    direction: 'inbound' as const,
    sender: { id: '+15125550100' },
    content: content as { type: string },
    ...extra,
  });

  it('reads the sender, text and line of a direct message', () => {
    expect(parsePhotonInbound(dm, message({ type: 'text', text: 'hi' }))).toEqual({
      phone: '+15125550100',
      text: 'hi',
      isGroup: false,
      eventId: 'spc-msg-1',
      line: '+15125559999',
      reaction: null,
      pollVote: null,
    });
  });

  it('reads a tap on a poll as a vote, named by the poll', () => {
    const tap = (selected: boolean) =>
      parsePhotonInbound(
        dm,
        message({
          type: 'poll_option',
          option: { title: 'hanging out' },
          selected,
          pollMessageGuid: 'POLL-1',
        }),
      );
    expect(tap(true)).toMatchObject({
      text: '(tapped "hanging out" in the poll)',
      pollVote: { pollId: 'POLL-1', option: 'hanging out', selected: true },
      reaction: null,
    });
    expect(tap(false)?.pollVote?.selected).toBe(false);
  });

  it('marks group messages, and keeps no line for the shared pool', () => {
    const group = { id: 'any;+;g', type: 'group' as const, phone: 'shared' };
    const parsed = parsePhotonInbound(group, message({ type: 'text', text: 'yo' }));
    expect(parsed?.isGroup).toBe(true);
    expect(parsed?.line).toBeNull();
  });

  it('accepts an Apple ID email as the sender handle', () => {
    const parsed = parsePhotonInbound(
      dm,
      message({ type: 'text', text: 'hi' }, { sender: { id: 'sam@icloud.com' } }),
    );
    expect(parsed?.phone).toBe('sam@icloud.com');
  });

  it('marks one-to-one texts read, but never group messages or our own', async () => {
    let reads = 0;
    const read = () => {
      reads++;
      return Promise.resolve();
    };
    await markRead(dm, { ...message({ type: 'text', text: 'hi' }), read });
    expect(reads).toBe(1);
    await markRead({ ...dm, type: 'group' }, { ...message({ type: 'text', text: 'hi' }), read });
    await markRead(dm, {
      ...message({ type: 'text', text: 'hi' }, { direction: 'outbound' }),
      read,
    });
    expect(reads).toBe(1);
  });

  it('records which message a tapback was on', () => {
    const parsed = parsePhotonInbound(
      dm,
      message({
        type: 'reaction',
        emoji: '❤️',
        target: { id: 'spc-msg-9', content: { type: 'text', text: 'on it, asking around now' } },
      }),
    );
    expect(parsed?.reaction).toEqual({
      targetId: 'spc-msg-9',
      targetText: 'on it, asking around now',
    });
    expect(parsePhotonInbound(dm, message({ type: 'text', text: 'hi' }))?.reaction).toBeNull();
  });

  it('turns a tapback into a line naming what was reacted to', () => {
    const reaction = message({
      type: 'reaction',
      emoji: '👍',
      target: {
        content: { type: 'text', text: 'Sam needs 2 for hoops at greg, 6pm tonight. you in?' },
      },
    });
    expect(parsePhotonInbound(dm, reaction)?.text).toBe(
      '(reacted 👍 to "Sam needs 2 for hoops at greg, 6pm tonight. you in?")',
    );
  });

  it('ignores read receipts, typing, attachments, our own sends and unknown types', () => {
    for (const content of [
      { type: 'read' },
      { type: 'typing', state: 'start' },
      { type: 'attachment', id: 'a', name: 'IMG.HEIC', mimeType: 'image/heic' },
      { type: 'addMember', members: ['+1'] },
      { type: 'something_new' },
      { type: 'text', text: '   ' },
    ]) {
      expect(parsePhotonInbound(dm, message(content))).toBeNull();
    }
    expect(
      parsePhotonInbound(dm, message({ type: 'text', text: 'hi' }, { direction: 'outbound' })),
    ).toBeNull();
  });
});
