/**
 * `npm run sim`: text moots from the terminal, in as many terminals as you like.
 *
 * The first terminal you start holds the simulated world (an in-memory
 * database, the real Claude agent, fake messaging and email). Every terminal
 * after that joins the same world as another phone, so you can ask for people
 * in one window and watch the invite arrive in another.
 *
 *   npm run sim          join as the next free phone (1, then 2, ...)
 *   npm run sim -- 3     join as phone 3
 *
 * Nothing is stored: the world lives in the first terminal and is gone when
 * it closes. Needs Claude credentials (ANTHROPIC_API_KEY in .env). Set
 * SIM_PORT to run two separate worlds side by side.
 */
import { runSimClient } from './simClient.js';
import { HELP, startSimHost } from './simHost.js';

const port = Number(process.env.SIM_PORT ?? 4747);
const want = process.argv[2] ? Number(process.argv[2]) : undefined;
if (want !== undefined && (!Number.isInteger(want) || want < 1)) {
  console.error('usage: npm run sim -- <phone number>, e.g. npm run sim -- 2');
  process.exit(1);
}

/** True if a simulator world is already being served on this machine. */
async function worldIsRunning(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/ping`, {
      signal: AbortSignal.timeout(500),
    });
    return ((await response.json()) as { sim?: boolean }).sim === true;
  } catch {
    return false;
  }
}

const host = (await worldIsRunning()) ? null : await startSimHost(port);

console.log(
  host
    ? 'moots simulator. This terminal holds the world: keep it open, and run `npm run sim` in other terminals to add phones.'
    : 'moots simulator. Joined the world running in your first terminal.',
);
if (host && !process.env.ANTHROPIC_API_KEY) {
  console.log(
    '  ANTHROPIC_API_KEY is not set, so moots will answer every text with its fallback message.',
  );
}
console.log(`${HELP.map((l) => `  ${l}`).join('\n')}\n`);

await runSimClient(port, want);
await host?.close();
process.exit(0);
