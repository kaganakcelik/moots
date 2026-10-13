/**
 * The Claude implementation of the agent port.
 *
 * One turn is a short loop: send the prompt, run any tools Claude asks for,
 * send the results back, and repeat until Claude produces its final reply.
 * The final reply is constrained to a fixed JSON shape (the texts to send and
 * the follow-up level), so there is no free-form output to parse.
 *
 * Each turn starts from a fresh message built from the database. Nothing from
 * a previous turn's model output is replayed, which keeps the request simple
 * and means a model can be swapped without migrating stored state.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { renderTurn, SYSTEM_PROMPT } from '../../agent/prompt.js';
import { TOOL_NAMES, TOOLS } from '../../agent/tools.js';
import type { Agent, AgentReply, AgentTurn, Logger, ToolExecutor } from '../../ports/services.js';

/** The shape Claude's final answer must take. */
const ReplySchema = z.object({
  messages: z.array(z.string()).describe('The texts to send, in order. Empty to send nothing.'),
  follow_up_level: z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .describe('0 = no reply needed, 1 = reply wanted with no rush, 2 = reply wanted soon.'),
});

/**
 * A turn that needs more round trips than this is stuck in a loop. Real turns
 * use one or two (a couple of tool calls, then the reply).
 */
const MAX_ROUND_TRIPS = 6;

/** Tool definitions in the provider's format, built once from the shared contract. */
const toolDefinitions: Anthropic.Tool[] = TOOL_NAMES.map((name) => ({
  name,
  description: TOOLS[name].description,
  input_schema: z.toJSONSchema(TOOLS[name].input) as Anthropic.Tool.InputSchema,
}));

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
      const response = await this.client.messages.parse({
        model: this.options.model,
        // Generous on purpose: the cap also covers the model's thinking, and a
        // reply cut off mid-thought costs a retry. Actual replies are tiny.
        max_tokens: 8000,
        // The system prompt and tool list are identical on every request, so
        // marking the end of the system prompt lets the provider cache both.
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        tools: toolDefinitions,
        // Low effort keeps replies fast; this is short conversational work.
        output_config: { effort: 'low', format: zodOutputFormat(ReplySchema) },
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
        messages.push({ role: 'assistant', content: response.content });

        // One at a time and in order: tools change the user's state, and a
        // later call in the same turn may depend on an earlier one.
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const call of calls) {
          const result = await executeTool(call.name, call.input);
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: JSON.stringify(result),
          });
        }
        // All results go back in a single message, as the API expects.
        messages.push({ role: 'user', content: results });
        continue;
      }

      if (response.stop_reason === 'end_turn' && response.parsed_output) {
        return {
          messages: response.parsed_output.messages.map((m) => m.trim()).filter(Boolean),
          followUpLevel: response.parsed_output.follow_up_level,
        };
      }

      // refusal, max_tokens, or a final answer that did not match the schema.
      throw new Error(
        `agent turn ended without a usable reply (stop_reason: ${response.stop_reason})`,
      );
    }

    throw new Error(`agent turn exceeded ${MAX_ROUND_TRIPS} round trips`);
  }
}
