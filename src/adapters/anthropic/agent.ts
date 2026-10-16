/**
 * The Claude implementation of the agent port.
 *
 * One turn is a short loop: send the prompt, run any tools Claude asks for,
 * send the results back, and repeat until Claude calls `send_reply`.
 *
 * The reply is itself a tool call rather than a constrained final message.
 * An earlier version asked for the reply as structured output, and the model
 * then often skipped its tools and went straight to the answer, telling users
 * things had been done that had not. Keeping the reply in the same channel as
 * the other tools removed that pull.
 *
 * Each turn starts from a fresh message built from the database. Nothing from
 * a previous turn's model output is replayed, which keeps the request simple
 * and means a model can be swapped without migrating stored state.
 */
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { renderTurn, SYSTEM_PROMPT } from '../../agent/prompt.js';
import { TOOL_NAMES, TOOLS } from '../../agent/tools.js';
import type { Agent, AgentReply, AgentTurn, Logger, ToolExecutor } from '../../ports/services.js';

/** The tool that ends a turn. Handled here, never passed to the application. */
const SEND_REPLY = 'send_reply';

const ReplySchema = z.object({
  messages: z.array(z.string()).describe('The texts to send, in order. Empty to send nothing.'),
  follow_up_level: z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .describe('0 = no reply needed, 1 = reply wanted with no rush, 2 = reply wanted soon.'),
});

/**
 * A turn that needs more round trips than this is stuck in a loop. Real turns
 * use two or three (tool calls, then the reply).
 */
const MAX_ROUND_TRIPS = 6;

/** Tool definitions in the provider's format, built once from the shared contract. */
const toolDefinitions: Anthropic.Tool[] = [
  ...TOOL_NAMES.map((name) => ({
    name,
    description: TOOLS[name].description,
    input_schema: z.toJSONSchema(TOOLS[name].input) as Anthropic.Tool.InputSchema,
  })),
  {
    name: SEND_REPLY,
    description:
      'Send your reply and end the turn. This is the only way to say anything to the person. Call it last and on its own, after you have read the results of every other tool you called this turn.',
    input_schema: z.toJSONSchema(ReplySchema) as Anthropic.Tool.InputSchema,
  },
];

export interface AnthropicAgentOptions {
  /** Model id, e.g. claude-haiku-5-5. Set by AGENT_MODEL. */
  model: string;
  timeZone: string;
  log: Logger;
  /** Omit to let the SDK find credentials (ANTHROPIC_API_KEY or an `ant` login). */
  apiKey?: string;
  /** For tests: a client to use instead of constructing one. */
  client?: Pick<Anthropic, 'messages'>;
}

export class AnthropicAgent implements Agent {
  private readonly client: Pick<Anthropic, 'messages'>;

  constructor(private readonly options: AnthropicAgentOptions) {
    this.client = options.client ?? new Anthropic(options.apiKey ? { apiKey: options.apiKey } : {});
  }

  async runTurn(turn: AgentTurn, executeTool: ToolExecutor): Promise<AgentReply> {
    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: renderTurn(turn, this.options.timeZone) },
    ];

    for (let round = 0; round < MAX_ROUND_TRIPS; round++) {
      const response = await this.client.messages.create({
        model: this.options.model,
        // Generous on purpose: the cap also covers the model's thinking, and a
        // reply cut off mid-thought costs a retry. Actual replies are tiny.
        max_tokens: 8000,
        // The system prompt and tool list are identical on every request, so
        // marking the end of the system prompt lets the provider cache both.
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        tools: toolDefinitions,
        output_config: { effort: 'medium' },
        messages,
      });

      this.options.log.info(
        {
          model: this.options.model,
          round,
          stopReason: response.stop_reason,
          inputTokens: response.usage.input_tokens,
          cachedTokens: response.usage.cache_read_input_tokens,
          outputTokens: response.usage.output_tokens,
        },
        'agent round trip',
      );

      if (response.stop_reason === 'tool_use') {
        const calls = response.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        );
        const reply = calls.find((call) => call.name === SEND_REPLY);
        const actions = calls.filter((call) => call.name !== SEND_REPLY);

        // Rarely the model stops for a tool without writing a tool call. There
        // are then no results to send back, and an empty message is rejected by
        // the API, so ask for the reply in words instead.
        if (calls.length === 0) {
          messages.push({ role: 'assistant', content: response.content });
          messages.push({ role: 'user', content: 'Finish the turn by calling send_reply.' });
          continue;
        }

        if (reply && actions.length === 0) {
          const parsed = ReplySchema.safeParse(reply.input);
          if (parsed.success) return toReply(parsed.data);
        }

        messages.push({ role: 'assistant', content: response.content });
        const results: Anthropic.ToolResultBlockParam[] = [];

        // One at a time and in order: tools change the user's state, and a
        // later call in the same turn may depend on an earlier one.
        for (const call of actions) {
          const result = await executeTool(call.name, call.input);
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: JSON.stringify(result),
          });
        }
        if (reply) {
          // A reply written alongside other tool calls was written before
          // their results existed, so it may claim something that then failed.
          // It is refused, and the model writes it again with the results in view.
          results.push({
            type: 'tool_result',
            tool_use_id: reply.id,
            is_error: true,
            content:
              actions.length > 0
                ? 'Not sent. Read the tool results above, then call send_reply again on its own.'
                : 'Not sent: the input did not match the schema. Call send_reply again with a messages array and a follow_up_level of 0, 1 or 2.',
          });
        }
        // All results go back in a single message, as the API expects.
        messages.push({ role: 'user', content: results });
        continue;
      }

      if (response.stop_reason === 'end_turn') {
        // The model answered in plain text instead of calling send_reply. The
        // text is still what it meant to say, so send it. Without a stated
        // level, a question gets the patient one and anything else gets none.
        const text = response.content
          .filter((block): block is Anthropic.TextBlock => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
          .trim();
        this.options.log.warn({ model: this.options.model }, 'agent replied without send_reply');
        return toReply({
          messages: text ? [text] : [],
          follow_up_level: text.endsWith('?') ? 1 : 0,
        });
      }

      // refusal or max_tokens.
      throw new Error(
        `agent turn ended without a usable reply (stop_reason: ${response.stop_reason})`,
      );
    }

    throw new Error(`agent turn exceeded ${MAX_ROUND_TRIPS} round trips`);
  }
}

function toReply(reply: z.infer<typeof ReplySchema>): AgentReply {
  return {
    messages: reply.messages.map((m) => m.trim()).filter(Boolean),
    followUpLevel: reply.follow_up_level,
  };
}
