/**
 * Core data shapes shared by every layer.
 *
 * These are plain types with no behavior and no dependency on the database
 * library, so the domain and application layers can be read and tested
 * without knowing how anything is stored.
 */
import type { InterestCategory, RequestActivity } from './activities.js';
import type { Gender, GenderPreference } from './gender.js';

/**
 * Where a user is in the getting-started flow. `active` means onboarding is
 * done. Email verification is not a step: it is asked for the first time they
 * file a request or say yes to an invite (see `HeldAction`).
 */
export type OnboardingStep =
  | 'awaiting_name'
  | 'awaiting_gender'
  | 'awaiting_gender_preference'
  | 'awaiting_interests'
  | 'active';

/**
 * What an unverified user tried to do, kept while they verify their email and
 * carried out by code the moment they press the button.
 */
export type HeldAction =
  | {
      kind: 'request';
      activity: RequestActivity;
      customActivity: string | null;
      spots: number;
      /** ISO time. */
      startsAt: string;
      location: string;
      event: string | null;
      note: string | null;
    }
  | { kind: 'accept'; requestId: string }
  /** Joining someone else's open game instead of filing their own. */
  | { kind: 'join'; requestId: string };

/**
 * How urgently moots should nudge if a text it sent goes unanswered.
 * 0 = never nudge, 1 = nudge after a long wait, 2 = nudge soon.
 * See docs/follow-up-levels.md.
 */
export type FollowUpLevel = 0 | 1 | 2;

export interface User {
  id: string;
  /** E.164 phone number, e.g. +15125550123. The user's identity. */
  phone: string;
  firstName: string | null;
  /** Set only once the address has been verified. */
  email: string | null;
  emailVerifiedAt: Date | null;
  onboardingStep: OnboardingStep;
  optedOutAt: Date | null;
  /** The three fields below are asked for later, right before a first match. */
  skillLevel: string | null;
  homeArea: string | null;
  availability: string | null;
  /**
   * Our number this person texts, when the provider has several. Null on a
   * shared pool, or before their first text.
   */
  linePhone: string | null;
  /** Something they asked for before signup finished, in their words. */
  pendingRequest: string | null;
  pendingRequestAt: Date | null;
  /** When a signed-up user last changed their name, for the change limit. */
  nameChangedAt: Date | null;
  heldAction: HeldAction | null;
  /** Other people's games they were last offered to join instead of filing their own. */
  offeredGameIds: string[] | null;
  offeredGamesAt: Date | null;
  /** Set only by the team. While in the future, their texts are ignored and they are never invited. */
  restrictedUntil: Date | null;
  restrictedAt: Date | null;
  restrictedReason: string | null;
  /** The signup interests poll's message id; taps on any other poll are ignored. */
  interestsPollId: string | null;
  /** What is tapped in that poll right now, saved after a pause (`pollSettleMs`). */
  pollChoices: InterestCategory[] | null;
  /** The background preset last set on their chat with moots. Null: none yet. */
  chatBackground: string | null;
  /** Never shown to anyone; only decides who is invited. Null: not asked yet. */
  gender: Gender | null;
  genderPreference: GenderPreference | null;
  createdAt: Date;
}

export interface Interests {
  /** Broad categories: sports, hanging out, studying, other. */
  categories: InterestCategory[];
  /** Things the user named that are not on the list, kept as typed. */
  other: string[];
}

export type MessageDirection = 'inbound' | 'outbound';

/** Who wrote an outbound text: the AI, a fixed template, or a nudge. */
export type MessageKind = 'user' | 'agent' | 'template' | 'invite' | 'nudge' | 'admin';

export interface Message {
  id: string;
  userId: string;
  direction: MessageDirection;
  kind: MessageKind;
  body: string;
  followUpLevel: FollowUpLevel;
  /** The request this text is about, if any. Lets a nudge check the request is still live. */
  requestId: string | null;
  /** The provider's id for an outbound text, used to tell which message a tapback is on. */
  providerMessageId: string | null;
  createdAt: Date;
}

/**
 * open: still looking for people.
 * filled: every spot taken, group chat created.
 * partial: closed with some but not all spots taken, group chat created.
 * unfilled: closed with nobody.
 * cancelled: the requester called it off.
 */
export type RequestStatus = 'open' | 'filled' | 'partial' | 'unfilled' | 'cancelled';

export interface MeetupRequest {
  id: string;
  requesterId: string;
  activity: RequestActivity;
  /** For activity "other": what it is, as invites say it ("a jam session"). */
  customActivity: string | null;
  /** For activity "other": typed interests that fit it, used to pick who is asked first. */
  interestLabels: string[];
  /** Only this gender is invited; null for a mixed request. */
  onlyGender: 'male' | 'female' | null;
  /** How many other people the requester wants. */
  spots: number;
  startsAt: Date;
  location: string;
  /** A specific game or event ("texas vs ou game"). Only for activities that take one. */
  event: string | null;
  note: string | null;
  status: RequestStatus;
  /** When moots stops looking and settles with whoever said yes. */
  expiresAt: Date;
  groupChatId: string | null;
  /** When the requester was told everyone available had been asked. */
  everyoneAskedAt: Date | null;
  /** When the organizer last edited the time, place, note, game name or size. */
  updatedAt: Date | null;
  /** The line the group chat was created on. */
  groupLinePhone: string | null;
  createdAt: Date;
}

/** missed: the request closed before this person answered. */
export type InviteStatus = 'sent' | 'accepted' | 'declined' | 'missed';

export interface Invite {
  id: string;
  requestId: string;
  userId: string;
  wave: number;
  /** False when they did not list the activity and were asked whether they would try it. */
  matchedInterest: boolean;
  /**
   * True when they joined on their own (asked for the same thing and took a
   * spot in this game) rather than being invited. Not counted against the
   * daily invite limit.
   */
  selfJoined: boolean;
  status: InviteStatus;
  sentAt: Date;
  respondedAt: Date | null;
  /** When they were put into the group chat. Null until then. */
  addedToGroupAt: Date | null;
}

/** A user who could be invited to a request, with what matching needs to rank them. */
export interface Candidate {
  userId: string;
  /** Listed the request's activity. Everyone else is asked only once matches run short. */
  matchesInterest: boolean;
  invitesLast24h: number;
  lastInvitedAt: Date | null;
}

export interface Job {
  id: string;
  kind: string;
  payload: unknown;
  /** Jobs sharing a lock key never run at the same time (one user's texts stay in order). */
  lockKey: string | null;
  runAt: Date;
  attempts: number;
}
