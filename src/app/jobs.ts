/**
 * The kinds of background job and the data each carries.
 *
 * Use cases enqueue jobs through these helpers so that a job's name and
 * payload shape are defined in exactly one place. The worker
 * (`jobs/worker.ts`) reads the same definitions to dispatch them.
 */
import { z } from 'zod';

/** A text that arrived from the messaging provider and has not been handled yet. */
export const InboundPayload = z.object({
  phone: z.string(),
  text: z.string(),
  isGroup: z.boolean(),
  eventId: z.string(),
  /**
   * Our number the text arrived on, when the provider has several. Replies go
   * out from the same one. Null on a shared pool, where there is none to pin.
   */
  line: z.string().nullable().default(null),
  /**
   * Set when this is a tapback rather than typed text: which of moots' messages
   * it was on. Only a tapback on an invite is an answer; others are ignored.
   */
  /** Set when this is a tap on a poll moots sent, not typed text. Handled by code, never the AI. */
  pollVote: z
    .object({
      /** The poll's message id, as returned when it was sent. */
      pollId: z.string(),
      /** The option's label, e.g. "hanging out". */
      option: z.string(),
      /** False when they untapped it. */
      selected: z.boolean(),
    })
    .nullable()
    .default(null),
  reaction: z
    .object({
      /** The provider's id for the message reacted to, if it gave one. */
      targetId: z.string().nullable(),
      /** The text of the message reacted to, if it gave one. */
      targetText: z.string().nullable(),
    })
    .nullable()
    .default(null),
});
export type InboundPayload = z.infer<typeof InboundPayload>;

/** A nudge for one unanswered outbound message. */
export const NudgePayload = z.object({ messageId: z.string() });
/** The next wave of invites for a request. */
export const WavePayload = z.object({ requestId: z.string(), wave: z.number().int() });
/** Stop looking and settle a request with whoever said yes. */
export const SettlePayload = z.object({ requestId: z.string() });
/** Bring a request's group chat up to date with everyone who has said yes. */
export const GroupPayload = z.object({ requestId: z.string() });
/** Tell the people involved that the organizer changed the plan. */
export const UpdateNoticePayload = z.object({ requestId: z.string(), updatedAt: z.string() });
/** Save someone's interests poll choices once they stop tapping. */
export const PollSettlePayload = z.object({ userId: z.string() });
/** Ask everyone in a meetup whether it happened. */
export const CheckinPayload = z.object({ requestId: z.string() });

export const JOB_KINDS = {
  inbound: 'inbound',
  nudge: 'nudge',
  wave: 'wave',
  settle: 'settle',
  group: 'group',
  updateNotice: 'update_notice',
  checkin: 'checkin',
  pollSettle: 'poll_settle',
} as const;

/**
 * The lock key for everything that touches one person's conversation.
 *
 * Inbound texts and nudges for the same phone share it, so they are handled
 * strictly one at a time and in order. Keyed by phone, not user id, because
 * the first text arrives before a user record exists.
 */
export function conversationLock(phone: string): string {
  return `phone:${phone}`;
}

/**
 * The lock key for everything that acts on one request: its invite waves, its
 * settlement and its check-in. Sharing it means a wave can never run at the
 * same moment the request is being closed.
 */
export function requestLock(requestId: string): string {
  return `request:${requestId}`;
}
