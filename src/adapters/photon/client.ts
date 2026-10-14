/**
 * Sends iMessages through Photon (the Spectrum SDK).
 *
 * Photon has no HTTP send endpoint, so sends go through a live SDK instance
 * created in `main.ts`. This class only depends on the small `PhotonTransport`
 * interface, so its rules can be tested without a Photon account.
 *
 * Three Photon facts shape it (details in docs/photon.md):
 *  - On the free and Pro plans the project sends from a shared pool of
 *    numbers that cannot create group chats. In that mode a group chat is
 *    simulated by texting each member the intro, so a whole request can be
 *    tested end to end before paying for a dedicated line.
 *  - With several dedicated lines, a send without a line goes out from a
 *    random one. Every send passes the line the person texted, so they always
 *    hear from the number they know.
 *  - Sends take no idempotency key. Keys are remembered in memory instead, so
 *    a job retried in the same process does not text twice.
 */
import type { Messaging, SentMessage } from '../../ports/services.js';

/** The two SDK operations moots needs, implemented over a live Spectrum instance in main.ts. */
export interface PhotonTransport {
  /** Sends a text in the one-to-one chat with `to`. Returns the message id, if any. */
  sendDirect(to: string, body: string, line: string | null): Promise<string | null>;
  /** Creates a group chat with `to`, sends `body` into it, and returns the chat id. */
  createGroup(to: string[], body: string, line: string | null): Promise<string>;
}

export interface PhotonMessagingOptions {
  transport: PhotonTransport;
  /** "shared" on the free and Pro plans, "dedicated" on Business. */
  lineType: 'shared' | 'dedicated';
  /** Called when a group chat is simulated because the plan cannot create one. */
  onSimulatedGroup?: (to: string[]) => void;
}

/** How many recent idempotency keys to remember. Retries happen within minutes, so this is plenty. */
const REMEMBERED_KEYS = 5000;

export const SIMULATED_GROUP_PREFIX =
  "(test mode: photon's free plan can't make group chats, so this is where the group chat would start)";

export class PhotonMessaging implements Messaging {
  private readonly sent = new Map<string, SentMessage | string>();

  constructor(private readonly options: PhotonMessagingOptions) {}

  async sendText(
    to: string,
    body: string,
    idempotencyKey: string,
    line: string | null = null,
  ): Promise<SentMessage> {
    const previous = this.sent.get(idempotencyKey);
    if (previous && typeof previous !== 'string') return previous;

    const id = await this.options.transport.sendDirect(to, body, line);
    const result = { providerMessageId: id };
    this.remember(idempotencyKey, result);
    return result;
  }

  async createGroupChat(
    to: string[],
    body: string,
    idempotencyKey: string,
    line: string | null = null,
  ): Promise<string> {
    const previous = this.sent.get(idempotencyKey);
    if (typeof previous === 'string') return previous;

    let chatId: string;
    if (this.options.lineType === 'shared') {
      for (const member of to) {
        await this.options.transport.sendDirect(
          member,
          `${SIMULATED_GROUP_PREFIX}\n\n${body}`,
          line,
        );
      }
      this.options.onSimulatedGroup?.(to);
      chatId = `simulated:${idempotencyKey}`;
    } else {
      chatId = await this.options.transport.createGroup(to, body, line);
    }
    this.remember(idempotencyKey, chatId);
    return chatId;
  }

  private remember(key: string, value: SentMessage | string): void {
    this.sent.set(key, value);
    // Maps iterate in insertion order, so the first key is the oldest.
    if (this.sent.size > REMEMBERED_KEYS) {
      const oldest = this.sent.keys().next().value;
      if (oldest !== undefined) this.sent.delete(oldest);
    }
  }
}
