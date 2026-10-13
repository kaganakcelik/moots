import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { AnthropicAgent } from '../../src/adapters/anthropic/agent.js';
import { silentLogger } from '../../src/adapters/fakes/index.js';
import { LinqError, LinqMessaging } from '../../src/adapters/linq/client.js';
import { parseLinqInbound } from '../../src/adapters/linq/webhook.js';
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
      parse: (params: Anthropic.MessageCreateParams) => {
        // Snapshot the messages: the adapter keeps appending to the same array.
        requests.push({ ...params, messages: structuredClone(params.messages) });
        return Promise.resolve(responses[requests.length - 1]);
      },
    },
  } as unknown as Pick<Anthropic, 'messages'>;
  return { client, requests };
}

const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0 };

describe('AnthropicAgent', () => {
  it('runs requested tools, returns their results, and reads the final reply', async () => {
    const { client, requests } = fakeClient([
      {
        stop_reason: 'tool_use',
        usage,
        content: [
          { type: 'tool_use', id: 'call-1', name: 'set_name', input: { first_name: 'Sam' } },
          {
            type: 'tool_use',
            id: 'call-2',
            name: 'submit_email',
            input: { email: 's@utexas.edu' },
          },
        ],
      },
      {
        stop_reason: 'end_turn',
        usage,
        content: [],
        parsed_output: { messages: [' sent you a link, tap it '], follow_up_level: 2 },
      },
    ]);
    const agent = new AnthropicAgent({
      model: 'claude-haiku-5-5',
      timeZone: 'America/Chicago',
      log: silentLogger,
      client,
    });

    const called: string[] = [];
    const reply = await agent.runTurn(turn, (name) => {
      called.push(name);
      return Promise.resolve({ ok: true });
    });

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

  it('fails the turn when the model refuses or runs out of tokens', async () => {
    const { client } = fakeClient([{ stop_reason: 'refusal', usage, content: [] }]);
    const agent = new AnthropicAgent({
      model: 'm',
      timeZone: 'America/Chicago',
      log: silentLogger,
      client,
    });
    await expect(agent.runTurn(turn, () => Promise.resolve({}))).rejects.toThrow('refusal');
  });

  it('gives up on a turn that never stops calling tools', async () => {
    const loop = {
      stop_reason: 'tool_use',
      usage,
      content: [{ type: 'tool_use', id: 'c', name: 'opt_out', input: {} }],
    };
    const { client } = fakeClient(Array.from({ length: 10 }, () => loop));
    const agent = new AnthropicAgent({
      model: 'm',
      timeZone: 'America/Chicago',
      log: silentLogger,
      client,
    });
    await expect(agent.runTurn(turn, () => Promise.resolve({}))).rejects.toThrow('round trips');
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

describe('LinqMessaging', () => {
  const capture = (status: number, body: unknown) => {
    const calls: { url: string; body: unknown; auth: string | null }[] = [];
    const fetchStub: typeof fetch = (input, init) => {
      calls.push({
        // eslint-disable-next-line @typescript-eslint/no-base-to-string
        url: String(input),
        body: JSON.parse(init?.body as string) as unknown,
        auth: new Headers(init?.headers).get('authorization'),
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    };
    return { calls, fetchStub };
  };

  it('sends a one-to-one text with an idempotency key', async () => {
    const { calls, fetchStub } = capture(200, { chat_id: 'c1', message: { id: 'm1' } });
    const linq = new LinqMessaging({ apiKey: 'key', fromNumber: '+15125550000', fetch: fetchStub });

    expect(await linq.sendText('+15125550100', 'hey', 'reply:1')).toEqual({
      providerMessageId: 'm1',
    });
    expect(calls[0]).toEqual({
      url: 'https://api.linqapp.com/api/partner/v3/messages',
      auth: 'Bearer key',
      body: {
        to: ['+15125550100'],
        message: { parts: [{ type: 'text', value: 'hey' }], idempotency_key: 'reply:1' },
      },
    });
  });

  it('creates a group chat from our number and returns its id', async () => {
    const { calls, fetchStub } = capture(200, { chat: { id: 'group-1', is_group: true } });
    const linq = new LinqMessaging({ apiKey: 'key', fromNumber: '+15125550000', fetch: fetchStub });

    expect(await linq.createGroupChat(['+1', '+2'], 'moots here', 'group:9')).toBe('group-1');
    expect(calls[0]!.url).toBe('https://api.linqapp.com/api/partner/v3/chats');
    expect(calls[0]!.body).toMatchObject({ from: '+15125550000', to: ['+1', '+2'] });
  });

  it('raises an error carrying the status when Linq rejects a request', async () => {
    const { fetchStub } = capture(403, { error: 'line flagged' });
    const linq = new LinqMessaging({ apiKey: 'key', fromNumber: '+1', fetch: fetchStub });
    await expect(linq.sendText('+2', 'hey', 'k')).rejects.toBeInstanceOf(LinqError);
  });
});

describe('parseLinqInbound', () => {
  const event = (data: Record<string, unknown>) => ({
    event_type: 'message.received',
    event_id: 'evt-1',
    data: {
      chat: { id: 'chat-1', is_group: false },
      sender_handle: { handle: '+15125550100' },
      parts: [{ type: 'text', value: 'hi' }],
      ...data,
    },
  });

  it('reads the sender, text and group flag', () => {
    expect(parseLinqInbound(event({}))).toEqual({
      phone: '+15125550100',
      text: 'hi',
      isGroup: false,
      eventId: 'evt-1',
    });
    expect(parseLinqInbound(event({ chat: { id: 'c', is_group: true } }))?.isGroup).toBe(true);
  });

  it('joins several text parts and skips media', () => {
    const parsed = parseLinqInbound(
      event({
        parts: [
          { type: 'text', value: 'look' },
          { type: 'media', url: 'https://cdn.linqapp.com/x.jpg' },
          { type: 'text', value: 'at this' },
        ],
      }),
    );
    expect(parsed?.text).toBe('look\nat this');
  });

  it('returns null for a message with no text, and for malformed payloads', () => {
    expect(parseLinqInbound(event({ parts: [{ type: 'media', url: 'x' }] }))).toBeNull();
    expect(parseLinqInbound({ event_type: 'message.received' })).toBeNull();
    expect(parseLinqInbound('not json')).toBeNull();
  });
});
