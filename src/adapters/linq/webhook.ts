/**
 * Linq webhooks: checking that a request really came from Linq, and turning
 * its payload into the inbound-text shape the application understands.
 *
 * Linq signs webhooks with the Standard Webhooks scheme: an HMAC-SHA256 over
 * `{id}.{timestamp}.{body}`. The signature must be computed over the raw
 * request body, byte for byte, before any JSON parsing.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { InboundPayload } from '../../app/jobs.js';

/** Reject anything older than this, so a captured request cannot be replayed later. */
const TOLERANCE_MS = 5 * 60_000;

export interface WebhookHeaders {
  id: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
}

/**
 * Returns true if the signature is valid and the request is recent.
 * @param secret The subscription's signing secret, in the form `whsec_<base64>`.
 */
export function verifyLinqSignature(
  secret: string,
  headers: WebhookHeaders,
  rawBody: string,
  now: Date,
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;

  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds)) return false;
  if (Math.abs(now.getTime() - seconds * 1000) > TOLERANCE_MS) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest();

  // The header may carry several space-separated signatures (during secret
  // rotation), each prefixed with its version: "v1,<base64>".
  return signature.split(' ').some((candidate) => {
    const [version, value] = candidate.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    // timingSafeEqual avoids leaking how many leading bytes matched.
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/**
 * The parts of a `message.received` event we read, for webhook version
 * 2026-02-03. Unknown fields are ignored so additions on Linq's side do not
 * break parsing.
 */
const MessageReceived = z.object({
  event_type: z.literal('message.received'),
  event_id: z.string(),
  data: z.object({
    direction: z.string().optional(),
    chat: z.object({ id: z.string(), is_group: z.boolean().optional() }),
    sender_handle: z.object({ handle: z.string(), is_me: z.boolean().optional() }),
    parts: z.array(z.object({ type: z.string(), value: z.string().optional() })),
  }),
});

/**
 * Extracts an inbound text from a webhook payload.
 *
 * Returns null for anything that is not a text someone sent us: other event
 * types (delivery receipts, chat updates), our own messages echoed back, and
 * messages with no text such as a lone photo.
 */
export function parseLinqInbound(payload: unknown): InboundPayload | null {
  const parsed = MessageReceived.safeParse(payload);
  if (!parsed.success) return null;

  const { data, event_id } = parsed.data;
  if (data.sender_handle.is_me || data.direction === 'outbound') return null;

  const text = data.parts
    .filter((part) => part.type === 'text' && part.value)
    .map((part) => part.value)
    .join('\n')
    .trim();
  if (!text) return null;

  return {
    phone: data.sender_handle.handle,
    text,
    isGroup: data.chat.is_group ?? false,
    eventId: event_id,
  };
}
