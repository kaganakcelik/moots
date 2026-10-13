/**
 * The Linq implementation of the messaging port: sending texts and creating
 * group chats over Linq's partner API.
 *
 * Written against Linq's public docs before sandbox access, so the request
 * and response shapes here are the first thing to confirm with a real
 * account. Everything Linq-specific is confined to this folder; see
 * docs/linq.md for what is confirmed and what is not.
 */
import { z } from 'zod';
import type { Messaging, SentMessage } from '../../ports/services.js';

const BASE_URL = 'https://api.linqapp.com/api/partner/v3';

const SendResponse = z.object({
  chat_id: z.string().optional(),
  message: z.object({ id: z.string() }).partial().optional(),
});

const CreateChatResponse = z.object({
  chat: z.object({ id: z.string() }),
});

export interface LinqOptions {
  apiKey: string;
  /** Our number in E.164 form. Group chats are created from it. */
  fromNumber: string;
  /** For tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Raised when Linq answers with an error status. Carries what is needed to debug it. */
export class LinqError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    path: string,
  ) {
    super(`Linq ${path} failed with ${status}: ${body.slice(0, 500)}`);
    this.name = 'LinqError';
  }
}

export class LinqMessaging implements Messaging {
  private readonly fetch: typeof fetch;

  constructor(private readonly options: LinqOptions) {
    this.fetch = options.fetch ?? fetch;
  }

  /**
   * Sends a one-to-one text. Uses the endpoint that reuses the existing chat
   * with the recipient, which is always present because users text us first.
   */
  async sendText(to: string, body: string, idempotencyKey: string): Promise<SentMessage> {
    const json = await this.post('/messages', {
      to: [to],
      message: { parts: [{ type: 'text', value: body }], idempotency_key: idempotencyKey },
    });
    return { providerMessageId: SendResponse.parse(json).message?.id ?? null };
  }

  /**
   * Creates a group chat with our number and everyone in `to`.
   *
   * Two Linq rules shape how this is called (see docs/linq.md):
   *  - The opening message may not contain a link, so `body` is plain text.
   *  - Creating a chat with the same people as an existing one returns that
   *    existing chat, so a repeat crew lands back in their old group.
   */
  async createGroupChat(to: string[], body: string, idempotencyKey: string): Promise<string> {
    const json = await this.post('/chats', {
      from: this.options.fromNumber,
      to,
      message: { parts: [{ type: 'text', value: body }], idempotency_key: idempotencyKey },
    });
    return CreateChatResponse.parse(json).chat.id;
  }

  private async post(path: string, payload: unknown): Promise<unknown> {
    const response = await this.fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    if (!response.ok) throw new LinqError(response.status, text, path);
    return text ? (JSON.parse(text) as unknown) : {};
  }
}
