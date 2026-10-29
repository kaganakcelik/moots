/**
 * The storage port: everything the application layer needs from the database.
 *
 * Use cases call these methods and never write SQL. The one implementation is
 * `adapters/db/store.ts` (Postgres through Drizzle). Tests and the simulator
 * use that same implementation on an in-process Postgres, so there is no
 * hand-written fake to drift out of sync with the real queries.
 */
import type { RequestActivity } from '../domain/activities.js';
import type {
  Candidate,
  FollowUpLevel,
  Interests,
  Invite,
  InviteStatus,
  Job,
  MeetupRequest,
  Message,
  MessageDirection,
  MessageKind,
  OnboardingStep,
  RequestStatus,
  User,
} from '../domain/types.js';

export interface UserStore {
  findById(id: string): Promise<User | null>;
  findByPhone(phone: string): Promise<User | null>;
  /** Returns the existing user for `phone`, or creates a bare record for it. */
  findOrCreateByPhone(phone: string, at: Date): Promise<{ user: User; created: boolean }>;
  /** The verified account holding `email`, if any. */
  findByEmail(email: string): Promise<User | null>;
  update(
    id: string,
    patch: Partial<
      Pick<
        User,
        | 'firstName'
        | 'email'
        | 'emailVerifiedAt'
        | 'onboardingStep'
        | 'optedOutAt'
        | 'skillLevel'
        | 'homeArea'
        | 'availability'
        | 'linePhone'
        | 'pendingRequest'
        | 'pendingRequestAt'
        | 'nameChangedAt'
        | 'heldAction'
        | 'offeredGameIds'
        | 'offeredGamesAt'
        | 'restrictedUntil'
        | 'restrictedAt'
        | 'restrictedReason'
        | 'interestsPollId'
        | 'pollChoices'
        | 'chatBackground'
        | 'gender'
        | 'genderPreference'
      >
    >,
  ): Promise<User>;
  getInterests(userId: string): Promise<Interests>;
  /** Replaces the user's interests with exactly these. */
  setInterests(userId: string, interests: Interests): Promise<void>;
  /** Distinct off-list interests users have typed, most common first. */
  listOtherInterestLabels(limit: number): Promise<string[]>;
}

export interface Verification {
  id: string;
  userId: string;
  email: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface VerificationStore {
  create(v: {
    userId: string;
    email: string;
    tokenHash: string;
    expiresAt: Date;
    createdAt: Date;
  }): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<Verification | null>;
  /** The newest link sent to this user that has not been used. */
  latestPendingForUser(userId: string): Promise<Verification | null>;
  countCreatedSince(userId: string, since: Date): Promise<number>;
  markUsed(id: string, at: Date): Promise<void>;
  /** Kills every unused link for a user, so only the newest one works. */
  expireAllForUser(userId: string, at: Date): Promise<void>;
}

export interface NewMessage {
  userId: string;
  direction: MessageDirection;
  kind: MessageKind;
  body: string;
  followUpLevel?: FollowUpLevel;
  requestId?: string | null;
  providerMessageId?: string | null;
  createdAt: Date;
}

export interface MessageStore {
  insert(message: NewMessage): Promise<Message>;
  findById(id: string): Promise<Message | null>;
  /** The most recent messages for a user, oldest first. */
  recent(userId: string, limit: number): Promise<Message[]>;
  /** The newest message of any direction, used to tell whether a nudge is still relevant. */
  latest(userId: string): Promise<Message | null>;
  /** How many texts the user sent since a time, for the per-person text limit. */
  countInboundSince(userId: string, since: Date): Promise<number>;
}

export interface NewRequest {
  requesterId: string;
  activity: RequestActivity;
  customActivity: string | null;
  interestLabels: string[];
  onlyGender: 'male' | 'female' | null;
  spots: number;
  startsAt: Date;
  location: string;
  event: string | null;
  note: string | null;
  expiresAt: Date;
  createdAt: Date;
}

/** The outcome of someone saying yes to an invite. */
export type AcceptResult =
  /** They got a spot. `filled` is true if that was the last one. */
  | { outcome: 'accepted'; filled: boolean }
  /** Every spot was already taken. */
  | { outcome: 'full' }
  /** The request is no longer open (cancelled, expired or already settled). */
  | { outcome: 'closed' };

export interface RequestStore {
  create(request: NewRequest): Promise<MeetupRequest>;
  findById(id: string): Promise<MeetupRequest | null>;
  listOpenByRequester(userId: string): Promise<MeetupRequest[]>;
  /** How many requests the user filed since a time, cancelled ones included. */
  countCreatedByRequesterSince(userId: string, since: Date): Promise<number>;
  /**
   * This user's requests that are still looking or already filled, starting
   * between `from` and `to`. Used to catch the same request filed twice.
   */
  listLiveByRequesterStartingBetween(
    userId: string,
    from: Date,
    to: Date,
  ): Promise<MeetupRequest[]>;
  /**
   * Moves a request out of `open`. Returns false if it was not open, which
   * makes closing safe to attempt from two places at once.
   */
  close(id: string, status: Exclude<RequestStatus, 'open'>, at: Date): Promise<boolean>;
  setGroupChat(id: string, groupChatId: string, linePhone: string | null): Promise<void>;
  /**
   * Moves a filled request back to `open`, for when a spot frees up before it
   * starts. Returns false if it was not filled.
   */
  reopen(id: string): Promise<boolean>;
  /**
   * Calls a request off while it is still looking or already full. Returns
   * false if it was neither (already cancelled, or closed at its start).
   */
  cancel(id: string, at: Date): Promise<boolean>;
  /**
   * Everyone's requests for this activity that are still looking and start
   * between `from` and `to`, earliest filed first. Used to offer someone a
   * game already going instead of filing a second one.
   */
  listOpenForActivityStartingBetween(
    activity: MeetupRequest['activity'],
    from: Date,
    to: Date,
  ): Promise<MeetupRequest[]>;
  /** This user's own requests that are looking or full and start after `from`. */
  listUpcomingByRequester(userId: string, from: Date): Promise<MeetupRequest[]>;
  /**
   * Records that the requester was told everyone available has been asked.
   * Returns false if that was already recorded, so the notice goes out once.
   */
  markEveryoneAsked(id: string, at: Date): Promise<boolean>;
  /** Applies an organizer's edit. Only touches the fields given. */
  update(
    id: string,
    patch: Partial<
      Pick<
        MeetupRequest,
        'startsAt' | 'location' | 'event' | 'note' | 'spots' | 'expiresAt' | 'updatedAt'
      >
    >,
  ): Promise<MeetupRequest>;
}

export interface InviteWithRequest {
  invite: Invite;
  request: MeetupRequest;
  requesterFirstName: string | null;
}

export interface InviteStore {
  createMany(
    requestId: string,
    /** selfJoined: they joined on their own; see `Invite.selfJoined`. */
    invitees: { userId: string; matchedInterest: boolean; selfJoined?: boolean }[],
    wave: number,
    sentAt: Date,
  ): Promise<void>;
  listForRequest(requestId: string): Promise<Invite[]>;
  /** Invites this user has not answered, on requests that are still open. */
  listOpenForUser(userId: string): Promise<InviteWithRequest[]>;
  /**
   * Invites sent to this user since `since` that closed before they answered:
   * the other person's request filled, started or was called off. Newest first.
   */
  listRecentlyClosedForUser(userId: string, since: Date): Promise<InviteWithRequest[]>;
  /** Every request this user said yes to, with its current state. */
  listAcceptedForUser(userId: string): Promise<InviteWithRequest[]>;
  /** Makes invites that were closed by a fill answerable again, after the request reopens. */
  reopenMissed(requestId: string): Promise<void>;
  find(requestId: string, userId: string): Promise<Invite | null>;
  /**
   * People who could still be invited to this request: onboarded, not opted
   * out, not restricted by the team at `now`, not the requester, not already
   * invited. Each is marked by whether they listed the request's activity.
   * `since` is the start of the rolling window used to count recent invites.
   */
  findCandidates(requestId: string, since: Date, now: Date): Promise<Candidate[]>;
  /**
   * Awards a spot if one is left. Runs in one transaction with the request row
   * locked, so two people saying yes at once cannot both take the last spot.
   */
  accept(requestId: string, userId: string, at: Date): Promise<AcceptResult>;
  setStatus(requestId: string, userId: string, status: InviteStatus, at: Date): Promise<void>;
  /** Marks every unanswered invite on a request as missed. */
  markUnansweredMissed(requestId: string): Promise<void>;
  /** Records that this person is now in the request's group chat. */
  markAddedToGroup(requestId: string, userId: string, at: Date): Promise<void>;
}

export interface Checkin {
  requestId: string;
  userId: string;
  attended: boolean | null;
}

/** Post-meetup "did it happen?" records. The source of the show-up rate. */
export interface CheckinStore {
  createMany(requestId: string, userIds: string[], askedAt: Date): Promise<void>;
  /** Check-ins this user has been asked about and not answered, newest first. */
  listPendingForUser(userId: string): Promise<Checkin[]>;
  answer(requestId: string, userId: string, attended: boolean, at: Date): Promise<boolean>;
}

export interface NewJob {
  kind: string;
  payload: unknown;
  runAt: Date;
  lockKey?: string | null;
}

export interface JobStore {
  enqueue(job: NewJob): Promise<string>;
  /** Claims up to `limit` due jobs so no other worker picks them up. */
  claimDue(now: Date, limit: number): Promise<Job[]>;
  complete(id: string, at: Date): Promise<void>;
  /** Records a failure. With `retryAt` the job runs again; without, it is marked failed. */
  fail(id: string, error: string, retryAt: Date | null, at: Date): Promise<void>;
  /** True if a job of this kind is waiting to run for this lock key. */
  hasPending(kind: string, lockKey: string): Promise<boolean>;
  /** Cancels pending jobs of one kind for one lock key. Returns how many. */
  cancel(kind: string, lockKey: string, at: Date): Promise<number>;
  /** Moves a claimed job to a later time without counting it as a failure. */
  reschedule(id: string, runAt: Date): Promise<void>;
}

export interface InboxStore {
  /**
   * Records a provider event. Returns false if this event id was already
   * stored, which is how a replayed or repeated delivery is dropped.
   */
  insertIfNew(eventId: string, payload: unknown, at: Date): Promise<boolean>;
}

export interface Flag {
  id: string;
  userId: string | null;
  reason: string;
  detail: string;
  createdAt: Date;
}

/** Things that need a human: reports, failures, anything the AI could not handle. */
export interface FlagStore {
  create(flag: { userId: string | null; reason: string; detail: string; at: Date }): Promise<void>;
  listOpen(): Promise<Flag[]>;
}

export interface Metrics {
  users: { total: number; verified: number; onboarded: number; optedOut: number };
  requests: Record<RequestStatus, number>;
  invites: Record<InviteStatus, number>;
  checkins: { asked: number; answered: number; attended: number };
  openFlags: number;
}

/** One row of the dashboard's user list. */
export interface AdminUserRow {
  user: User;
  interests: string[];
  lastMessageAt: Date | null;
  messageCount: number;
}

/** A text with who it was to or from, for the dashboard's live feed. */
export interface AdminMessageRow {
  message: Message;
  firstName: string | null;
  phone: string;
}

/** An invite as the dashboard shows it under a request. */
export interface AdminInviteRow {
  invite: Invite;
  firstName: string | null;
}

/** A request with its requester and every invite, for the dashboard. */
export interface AdminRequestRow {
  request: MeetupRequest;
  requesterFirstName: string | null;
  invites: AdminInviteRow[];
}

/**
 * Read-only queries for the admin dashboard. Each has a hard limit so no
 * page can pull the whole database.
 */
export interface AdminStore {
  /** Users, newest first, optionally only those at one signup step. */
  listUsers(options: { step: OnboardingStep | null; limit: number }): Promise<AdminUserRow[]>;
  /** The newest texts across everyone, newest first. */
  recentMessages(limit: number): Promise<AdminMessageRow[]>;
  /** Open requests, plus ones that closed since `closedSince`, soonest start first. */
  listRequests(options: {
    closedSince: Date;
    requesterId: string | null;
    limit: number;
  }): Promise<AdminRequestRow[]>;
  /** Invites this user received, newest first, with the request and who asked. */
  listInvitesForUser(userId: string, limit: number): Promise<InviteWithRequest[]>;
}

export interface Store {
  users: UserStore;
  verifications: VerificationStore;
  messages: MessageStore;
  requests: RequestStore;
  invites: InviteStore;
  checkins: CheckinStore;
  jobs: JobStore;
  inbox: InboxStore;
  flags: FlagStore;
  admin: AdminStore;
  metrics(): Promise<Metrics>;
}
