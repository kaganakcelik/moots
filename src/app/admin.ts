/**
 * Texts the team sends by hand, such as checking on someone stuck at signup.
 *
 * They go through `sendText` like every other text, so opt-out is respected,
 * the text is sent from the person's pinned line, and it lands in their
 * history where the AI will see it if they reply. One person at a time on
 * purpose: there is no way to text everyone from here.
 */
import { createHash } from 'node:crypto';
import type { Deps } from './deps.js';
import { sendText } from './outbox.js';

/** Long enough for a real note, short enough to stay one text. */
const ADMIN_TEXT_MAX_CHARS = 500;

export type AdminSendResult =
  { ok: true } | { ok: false; reason: 'unknown_user' | 'opted_out' | 'invalid_body' };

/**
 * Sends one text from moots to an existing user. Never creates a user and
 * never schedules a nudge.
 */
export async function sendAdminText(
  deps: Deps,
  phone: string,
  body: string,
): Promise<AdminSendResult> {
  const text = body.trim();
  if (!text || text.length > ADMIN_TEXT_MAX_CHARS) return { ok: false, reason: 'invalid_body' };
  const user = await deps.store.users.findByPhone(phone.trim());
  if (!user) return { ok: false, reason: 'unknown_user' };
  if (user.optedOutAt) return { ok: false, reason: 'opted_out' };

  // The same text to the same person within a minute is a retried request,
  // not a second message, so the provider drops it.
  const minute = Math.floor(deps.clock.now().getTime() / 60_000);
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16);
  await sendText(deps, user, text, {
    kind: 'admin',
    level: 0,
    idempotencyKey: `admin:${user.id}:${digest}:${minute}`,
  });
  return { ok: true };
}
