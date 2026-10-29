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
  maxInvitesPerDay: 4,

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

  /** A request stops looking for people this long before the event starts. 0: it looks until the start. */
  requestCloseBeforeStartMs: 0,
  /** ...but always stays open at least this long, so "right now" requests get a chance. */
  requestMinOpenMs: 20 * MINUTE,
  /**
   * A new request for the same activity starting within this of one the same
   * person already has going (looking or filled) is treated as a repeat.
   */
  duplicateRequestWindowMs: 30 * MINUTE,
  /**
   * Most open games of the same activity offered to someone about to file
   * their own, earliest filed first. See docs/decisions/0015.
   */
  similarGamesOffered: 3,
  /** How long those offered games stay in the AI's view, so a later "yeah" can join one. */
  offeredGamesTtlMs: 1 * HOUR,
  /** How far ahead a request may be scheduled. */
  requestMaxAheadMs: 7 * 24 * HOUR,
  /** Longest event name ("texas vs ou game"). Longer ones are cut at a word. */
  requestEventMaxChars: 40,
  /** Longest request note shown to invitees ("texas vs ou"). Longer ones are cut at a word. */
  requestNoteMaxChars: 80,
  /**
   * When everyone who can be asked has been, how long until moots looks again.
   * New people sign up and daily invite limits reset, so a request open for
   * days keeps finding people.
   */
  waveRetryWhenExhaustedMs: 60 * MINUTE,
  /** How long after the start time moots asks whether the meetup happened. */
  checkinAfterStartMs: 2 * HOUR,

  /**
   * How far back the AI is shown invites that closed before the person
   * answered, so a late "yeah" gets "that one filled up". The daily invite
   * limit keeps this to at most 4.
   */
  closedInviteLookbackMs: 24 * HOUR,

  /** How long a request made during signup is kept to pick up afterwards. */
  pendingRequestTtlMs: 24 * HOUR,

  /**
   * How often a signed-up user can change their name. Their name is in every
   * invite they send; renaming several times a minute was how a troll got an
   * offensive name past the checks. Changes during signup are not limited.
   */
  nameChangeCooldownMs: 7 * 24 * HOUR,

  /**
   * How long after the first tap on a signup poll its answer is saved and
   * signup moves on. Taps arrive one by one with no "done" button; later taps
   * are not waited for but still count (they update the answer quietly). At
   * 30 seconds after the last tap, people thought the poll was broken.
   */
  pollSettleMs: 4_000,

  /** Longest timed restriction the team can set; longer means "until lifted". */
  maxRestrictionDays: 365,

  /** Lifetime of an emailed verification link. */
  verificationTtlMs: 1 * HOUR,
  /** Most verification emails one user can trigger per hour. */
  maxVerificationEmailsPerHour: 3,

  /**
   * Texts from one person the AI answers per rolling hour and day. Every text
   * is a paid AI call; normal use (signup plus a request) is about 10, so
   * these only catch someone flooding the line. Past either, one fixed "slow
   * down" text, then silence. STOP always works.
   */
  maxInboundTextsPerHour: 30,
  maxInboundTextsPerDay: 100,
  /**
   * Requests one person can file per rolling day, cancelled ones included.
   * The open-request limit alone lets someone file, cancel and refile all
   * day, and every filing spends other people's daily invites.
   */
  maxRequestsPerDay: 5,

  /** Rows on the admin dashboard's user list and live feed. Hard caps so a page stays fast. */
  dashboardUserLimit: 1000,
  dashboardFeedLimit: 200,
  /** Texts shown on one user's dashboard page, newest kept. */
  dashboardConversationLimit: 500,
  /** How far back the dashboard's requests page lists closed requests, by start time. */
  dashboardClosedRequestsMs: 48 * HOUR,

  /** How many recent texts the agent is shown as conversation history. */
  agentHistoryLimit: 20,

  /** A job is retried this many times before it is marked failed and flagged. */
  jobMaxAttempts: 5,

  /**
   * The iMessage background on each person's chat with moots (one of Messages'
   * built-in presets, e.g. skyHaze). Set once per person, on their next text;
   * changing it here re-applies it the same way. Null leaves chats alone.
   * Group chats never get one.
   */
  chatBackground: 'skyHaze' as string | null,
};

export type Settings = typeof DEFAULT_SETTINGS;
