/**
 * One simulator terminal: plays a single phone against the shared world in
 * `simHost.ts`. It sends what you type to the host and prints what the host
 * pushes back (texts to your phone, invites to phones nobody is playing,
 * group chats, and notices).
 */
import { createInterface } from 'node:readline';
import type { CommandResult, SimEvent } from './simHost.js';

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const blue = (s: string) => `\x1b[34m${s}\x1b[0m`;
const magenta = (s: string) => `\x1b[35m${s}\x1b[0m`;

function render(event: SimEvent): string {
  switch (event.type) {
    case 'text':
      return `${blue('moots')}\n${blue('▌')} ${event.body}`;
    case 'elsewhere':
      return dim(`moots → ${event.to}\n▌ ${event.body}`);
    case 'group':
      return `${magenta(`group chat: ${event.members.join(', ')}`)}\n${magenta('▌')} ${event.body}`;
    case 'email':
      return dim(`a verification email went to ${event.to}. type /verify to tap the link.`);
    case 'notice':
      return dim(event.body);
  }
}

/**
 * Reads the host's event stream for one phone until it ends or is aborted.
 * Resolves true if the host went away, false if we stopped listening ourselves.
 */
async function listen(
  base: string,
  n: number,
  signal: AbortSignal,
  onEvent: (event: SimEvent, time: string) => void,
): Promise<boolean> {
  try {
    const response = await fetch(`${base}/events/${n}`, { signal });
    if (!response.body) return true;
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true });
      // Server-sent events are separated by a blank line.
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = block
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .join('');
        if (data) {
          const { event, time } = JSON.parse(data) as { event: SimEvent; time: string };
          onEvent(event, time);
        }
      }
    }
    return true;
  } catch {
    return !signal.aborted;
  }
}

export async function runSimClient(port: number, want: number | undefined): Promise<void> {
  const base = `http://127.0.0.1:${port}`;
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await response.json()) as T;
  };

  const joined = await post<{ n: number; time: string; notice: string | null }>('/join', {
    want,
  });
  if (joined.notice) console.log(`${dim(joined.notice)}\n`);
  let phone = joined.n;
  let time = joined.time;

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  // With piped input the interface closes at end of input while lines are
  // still queued, and prompting a closed interface throws.
  let inputClosed = false;
  readline.on('close', () => (inputClosed = true));

  const showPrompt = () => {
    if (inputClosed) return;
    readline.setPrompt(`${dim(time)} phone ${phone} > `);
    readline.prompt(true);
  };
  /** Prints above the prompt without mangling whatever is being typed. */
  const print = (text: string) => {
    process.stdout.write(`\r\x1b[K\n${text}\n\n`);
    showPrompt();
  };

  let stream = new AbortController();
  const follow = (n: number) => {
    stream = new AbortController();
    void listen(base, n, stream.signal, (event, now) => {
      time = now;
      print(render(event));
    }).then((hostGone) => {
      if (!hostGone) return;
      process.stdout.write(
        '\r\x1b[K\nThe simulator that started first has closed, so this one is done too.\n',
      );
      process.exit(0);
    });
  };
  follow(phone);

  showPrompt();
  for await (const line of readline) {
    const [command, arg] = line.trim().split(/\s+/);
    if (command === '/quit') break;

    if (command === '/as') {
      const n = Number(arg);
      if (!Number.isInteger(n) || n < 1) {
        print('usage: /as 2');
        continue;
      }
      stream.abort();
      phone = n;
      follow(phone);
      showPrompt();
      continue;
    }

    try {
      const result = await post<CommandResult>('/command', { n: phone, line });
      time = result.time;
      if (result.lines.length > 0) print(dim(result.lines.map((l) => `  ${l}`).join('\n')));
      else showPrompt();
    } catch {
      print('could not reach the simulator host');
    }
  }

  stream.abort();
  readline.close();
}
