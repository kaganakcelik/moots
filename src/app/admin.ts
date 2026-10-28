/**
 * What the team does by hand: texting one user, and restricting or lifting a
 * restriction on someone. None of this is reachable by the AI or by users;
 * only the admin endpoints call it.
 *
 * Texts the team sends by hand, such as checking on someone stuck at signup.
 *
 * They go through `sendText` like every other text, so opt-out is respected,
 * the text is sent from the person's pinned line, and it lands in their
 * history where the AI will see it if they reply. One person at a time on
 * purpose: there is no way to text everyone from here.
 */
import { createHash } from 'node:crypto';
import type { Deps } from './deps.js';
import { conversationLock, JOB_KINDS } from './jobs.js';
import { sendText } from './outbox.js';
import { resendInterestsPoll } from './signupPolls.js';
import { cancelRequest } from './requests.js';

/** Long enough for a real note, short enough to stay one text. */
const ADMIN_TEXT_MAX_CHARS = 500;

export type AdminSendResult =
  | { ok: true }
  | {
      ok: false;
      /** not_awaiting_interests: interestsPoll was asked for someone not on that step. */
      reason: 'unknown_user' | 'opted_out' | 'invalid_body' | 'not_awaiting_interests';
    };

/**
 * Sends one text from moots to an existing user. Never creates a user and
 * never schedules a nudge. With `interestsPoll`, a fresh signup interests
 * poll follows the text, for reminding someone stuck on that step.
 */
export async function sendAdminText(
  deps: Deps,
  phone: string,
  body: string,
  { interestsPoll = false }: { interestsPoll?: boolean } = {},
): Promise<AdminSendResult> {
  const text = body.trim();
  if (!text || text.length > ADMIN_TEXT_MAX_CHARS) return { ok: false, reason: 'invalid_body' };
  const user = await deps.store.users.findByPhone(phone.trim());
  if (!user) return { ok: false, reason: 'unknown_user' };
  if (user.optedOutAt) return { ok: false, reason: 'opted_out' };
  // Checked before sending, so a wrong target gets neither the text nor the poll.
  if (interestsPoll && user.onboardingStep !== 'awaiting_interests') {
    return { ok: false, reason: 'not_awaiting_interests' };
  }

  // The same text to the same person within a minute is a retried request,
  // not a second message, so the provider drops it.
  const minute = Math.floor(deps.clock.now().getTime() / 60_000);
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16);
  await sendText(deps, user, text, {
    kind: 'admin',
    level: 0,
    idempotencyKey: `admin:${user.id}:${digest}:${minute}`,
  });
  if (interestsPoll) await resendInterestsPoll(deps, user);
  return { ok: true };
}

/** Stored for "until lifted": far enough out never to arrive. */
const INDEFINITE_YEARS = 100;
/** A note for the team on why, shown on the dashboard. */
const RESTRICTION_REASON_MAX_CHARS = 200;

export type RestrictResult =
  | { ok: true; until: Date; cancelledRequests: number }
  | { ok: false; reason: 'unknown_user' | 'invalid_duration' };

/**
 * Restricts a user for a number of days, or until lifted. While restricted,
 * moots ignores their texts (after one vague "paused" reply), runs no AI for
 * them, never invites them, and refuses their requests. Restricting calls off
 * every upcoming game they organized, telling anyone who joined, and closes
 * their unanswered invites. Games they joined as a player are left alone.
 */
export async function restrictUser(
  deps: Deps,
  userId: string,
  options: { days: number | 'indefinite'; reason: string },
): Promise<RestrictResult> {
  const { store } = deps;
  const { days } = options;
  const timed = typeof days === 'number';
  if (timed && (!Number.isInteger(days) || days < 1 || days > deps.settings.maxRestrictionDays)) {
    return { ok: false, reason: 'invalid_duration' };
  }
  const user = await store.users.findById(userId);
  if (!user) return { ok: false, reason: 'unknown_user' };

  const now = deps.clock.now();
  const until = new Date(now);
  if (timed) until.setTime(now.getTime() + days * 24 * 60 * 60_000);
  else until.setUTCFullYear(until.getUTCFullYear() + INDEFINITE_YEARS);

  const restricted = await store.users.update(user.id, {
    restrictedUntil: until,
    restrictedAt: now,
    restrictedReason: options.reason.trim().slice(0, RESTRICTION_REASON_MAX_CHARS) || null,
    heldAction: null,
  });

  let cancelledRequests = 0;
  for (const request of await store.requests.listUpcomingByRequester(user.id, now)) {
    if ((await cancelRequest(deps, restricted, request.id)).ok) cancelledRequests++;
  }
  for (const { invite } of await store.invites.listOpenForUser(user.id)) {
    await store.invites.setStatus(invite.requestId, user.id, 'missed', now);
  }
  // A nudge would run the AI for them.
  await store.jobs.cancel(JOB_KINDS.nudge, conversationLock(user.phone), now);

  deps.log.warn({ userId, until, reason: options.reason }, 'user restricted by the team');
  return { ok: true, until, cancelledRequests };
}

/** Lifts a restriction now. They are not texted; things simply work again. */
export async function unrestrictUser(
  deps: Deps,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: 'unknown_user' }> {
  const user = await deps.store.users.findById(userId);
  if (!user) return { ok: false, reason: 'unknown_user' };
  await deps.store.users.update(user.id, { restrictedUntil: null });
  deps.log.warn({ userId }, 'restriction lifted by the team');
  return { ok: true };
}
