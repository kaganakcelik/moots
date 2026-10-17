/**
 * `npm run eval`: runs the sample-message test set against a real model.
 *
 * Each case gets a fresh in-memory database, so cases cannot affect each
 * other. The real agent runs against the real use cases; only messaging and
 * email are faked. Prints one line per case and a pass rate.
 *
 * This calls the Claude API and costs money (a fraction of a cent per case on
 * Haiku). To compare models:
 *
 *   AGENT_MODEL=claude-haiku-5-5  npm run eval
 *   AGENT_MODEL=claude-sonnet-5-5 npm run eval
 *
 * Pass a word to run only the cases whose name contains it: `npm run eval invite`.
 */
import { AnthropicAgent } from '../src/adapters/anthropic/agent.js';
import { AnthropicModerator } from '../src/adapters/anthropic/moderator.js';
import { silentLogger } from '../src/adapters/fakes/index.js';
import { buildTurn } from '../src/app/agentContext.js';
import { createToolExecutor } from '../src/app/tools.js';
import { DEFAULT_SETTINGS } from '../src/config/constants.js';
import { createTestApp } from '../tests/helpers.js';
import { CASES, type Outcome, type ToolCall } from './cases.js';

const model = process.env.AGENT_MODEL ?? 'claude-haiku-5-5';
const filter = process.argv[2]?.toLowerCase();
const cases = filter ? CASES.filter((c) => c.name.toLowerCase().includes(filter)) : CASES;

const agent = new AnthropicAgent({
  model,
  timeZone: DEFAULT_SETTINGS.timeZone,
  log: silentLogger,
  apiKey: process.env.ANTHROPIC_API_KEY || undefined,
});

// The real content check, so cases exercise both AIs together.
const moderator = new AnthropicModerator({
  model,
  apiKey: process.env.ANTHROPIC_API_KEY || undefined,
});

console.log(`Running ${cases.length} cases against ${model}\n`);

let passed = 0;
for (const evalCase of cases) {
  const app = await createTestApp();
  let problems: string[];
  try {
    const user = await evalCase.setup(app);
    // Set after setup so seeded users and requests do not spend real checks.
    app.deps.moderator = moderator;
    await app.deps.store.messages.insert({
      userId: user.id,
      direction: 'inbound',
      kind: 'user',
      body: evalCase.text,
      createdAt: app.clock.now(),
    });

    // Wrap the real tool executor to record what the model asked for.
    const execute = createToolExecutor(app.deps, user.id);
    const calls: ToolCall[] = [];
    const turn = await buildTurn(app.deps, user, {
      kind: 'inbound',
      text: evalCase.text,
      ...(evalCase.returning ? { returning: true } : {}),
    });
    const reply = await agent.runTurn(turn, async (name, input) => {
      const result = await execute(name, input);
      calls.push({ name, input: (input ?? {}) as Record<string, unknown>, result });
      return result;
    });

    const outcome: Outcome = {
      calls,
      messages: reply.messages,
      followUpLevel: reply.followUpLevel,
    };
    problems = evalCase.check(outcome);
    if (problems.length > 0) {
      problems.push(`reply: ${JSON.stringify(reply.messages)} (level ${reply.followUpLevel})`);
    }
  } catch (error) {
    problems = [`threw: ${error instanceof Error ? error.message : String(error)}`];
  } finally {
    await app.close();
  }

  if (problems.length === 0) {
    passed++;
    console.log(`  pass  ${evalCase.name}`);
  } else {
    console.log(`  FAIL  ${evalCase.name}`);
    for (const problem of problems) console.log(`          ${problem}`);
  }
}

console.log(`\n${passed}/${cases.length} passed on ${model}`);
process.exit(passed === cases.length ? 0 : 1);
