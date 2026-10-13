/**
 * Every tunable number in the product lives here.
 *
 * These are product decisions, not implementation details, so they are kept in
 * one place where they can be found, read and changed without hunting through
 * the code. Each use case receives them through `Deps.settings`, which lets
 * tests override a single value.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const DEFAULT_SETTINGS = {
  /** All user-facing times are shown in, and quiet hours measured in, this zone. */
  timeZone: 'America/Chicago',

  /** How many people are invited at once for a single request. */
  waveSize: 5,
  /** How long to wait for answers before inviting the next wave. */
  waveIntervalMs: 10 * MINUTE,
  /** Most invites one person can receive in any rolling 24 hours. */
  maxInvitesPerDay: 2,

  /** Follow-up level 1: reply wanted, no rush. */
  nudgeDelayLevel1Ms: 6 * HOUR,
  /** Follow-up level 2: reply wanted soon. Shortened when an event is close. */
  nudgeDelayLevel2Ms: 15 * MINUTE,
  /** Level 2 never nudges sooner than this, however close the event is. */
  nudgeMinDelayMs: 3 * MINUTE,

  /** No nudges or invites are sent from this local hour (inclusive)... */
  quietHoursStart: 23,
  /** ...until this local hour (exclusive). */
  quietHoursEnd: 8,

  /** A request stops looking for people this long before the event starts. */
  requestCloseBeforeStartMs: 15 * MINUTE,
  /** ...but always stays open at least this long, so "right now" requests get a chance. */
  requestMinOpenMs: 20 * MINUTE,
  /** How far ahead a request may be scheduled. */
  requestMaxAheadMs: 7 * 24 * HOUR,
  /** After the last possible wave, how long to wait before settling for a partial group. */
  requestSettleAfterLastWaveMs: 15 * MINUTE,
  /** How long after the start time moots asks whether the meetup happened. */
  checkinAfterStartMs: 2 * HOUR,

  /** Lifetime of an emailed verification link. */
  verificationTtlMs: 1 * HOUR,
  /** Most verification emails one user can trigger per hour. */
  maxVerificationEmailsPerHour: 3,

  /** How many recent texts the agent is shown as conversation history. */
  agentHistoryLimit: 20,

  /** A job is retried this many times before it is marked failed and flagged. */
  jobMaxAttempts: 5,
};

export type Settings = typeof DEFAULT_SETTINGS;
