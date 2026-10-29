/**
 * Database schema (Postgres, via Drizzle).
 *
 * This file is the source of truth for the tables. After changing it, run
 * `npm run db:generate` to produce a migration in ./drizzle, and commit both.
 * Never edit the database by hand. See docs/data-model.md for the reasoning
 * behind each table.
 */
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { InterestCategory, RequestActivity } from '../../domain/activities.js';
import type {
  FollowUpLevel,
  HeldAction,
  InviteStatus,
  MessageDirection,
  MessageKind,
  OnboardingStep,
  RequestStatus,
} from '../../domain/types.js';
import type { Gender, GenderPreference } from '../../domain/gender.js';

/** All timestamps are stored with time zone and read back as `Date`. */
const instant = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  phone: text('phone').notNull().unique(),
  firstName: text('first_name'),
  // Unique, and only written at verification, so one mailbox backs one account.
  email: text('email').unique(),
  emailVerifiedAt: instant('email_verified_at'),
  onboardingStep: text('onboarding_step')
    .$type<OnboardingStep>()
    .notNull()
    .default('awaiting_name'),
  optedOutAt: instant('opted_out_at'),
  skillLevel: text('skill_level'),
  homeArea: text('home_area'),
  availability: text('availability'),
  // Our number this person texts. With several lines, replies must come from it.
  linePhone: text('line_phone'),
  // Something they asked for before they finished signing up, in their words,
  // so it can be picked up once they are set up instead of being forgotten.
  pendingRequest: text('pending_request'),
  pendingRequestAt: instant('pending_request_at'),
  nameChangedAt: instant('name_changed_at'),
  // What an unverified user tried to do (file a request, say yes), carried out
  // when they verify. See HeldAction.
  heldAction: jsonb('held_action').$type<HeldAction>(),
  // Other people's games they were just offered instead of filing their own,
  // so a "yeah" on the next text can join one. See docs/decisions/0015.
  offeredGameIds: jsonb('offered_game_ids').$type<string[]>(),
  offeredGamesAt: instant('offered_games_at'),
  // Set only by the team (admin endpoints), never by the AI or the user. While
  // in the future, moots ignores their texts and never invites them.
  restrictedUntil: instant('restricted_until'),
  restrictedAt: instant('restricted_at'),
  restrictedReason: text('restricted_reason'),
  // The signup interests poll: its message id (taps name it) and what is
  // tapped right now. Taps arrive one by one and are settled after a pause.
  interestsPollId: text('interests_poll_id'),
  pollChoices: jsonb('poll_choices').$type<InterestCategory[]>(),
  // The background preset last set on their chat with moots, so it is set
  // once, and set again only when the setting changes.
  chatBackground: text('chat_background'),
  // Never shown to anyone; only decides who is invited (domain/gender.ts).
  gender: text('gender').$type<Gender>(),
  genderPreference: text('gender_preference').$type<GenderPreference>(),
  createdAt: instant('created_at').notNull(),
});

export const userInterests = pgTable(
  'user_interests',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // A broad category (sports, hanging_out, studying, other). The column is
    // still named "activity" from when interests were specific activities;
    // migration 0014 turned every row into its category.
    category: text('activity').$type<InterestCategory>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.category] }),
    // Matching asks "who is into sports", so the lookup is by category.
    index('user_interests_activity_idx').on(t.category),
  ],
);

export const userOtherInterests = pgTable(
  'user_other_interests',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.label] })],
);

export const emailVerifications = pgTable('email_verifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  // Only a hash of the link token is stored, so a database leak cannot verify accounts.
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: instant('expires_at').notNull(),
  usedAt: instant('used_at'),
  createdAt: instant('created_at').notNull(),
});

/** Inbound provider events as received. The primary key is what drops duplicate deliveries. */
export const inboundEvents = pgTable('inbound_events', {
  id: text('id').primaryKey(),
  payload: jsonb('payload').notNull(),
  receivedAt: instant('received_at').notNull(),
});

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Insertion order. Timestamps alone can tie when several texts go out together.
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    direction: text('direction').$type<MessageDirection>().notNull(),
    kind: text('kind').$type<MessageKind>().notNull(),
    body: text('body').notNull(),
    followUpLevel: smallint('follow_up_level').$type<FollowUpLevel>().notNull().default(0),
    requestId: uuid('request_id'),
    providerMessageId: text('provider_message_id'),
    createdAt: instant('created_at').notNull(),
  },
  (t) => [
    index('messages_user_seq_idx').on(t.userId, t.seq),
    // The admin dashboard's live feed reads the newest texts across everyone.
    index('messages_seq_idx').on(t.seq),
  ],
);

export const requests = pgTable(
  'requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activity: text('activity').$type<RequestActivity>().notNull(),
    // For activity "other": what it is, and which typed interests fit it.
    customActivity: text('custom_activity'),
    interestLabels: jsonb('interest_labels').$type<string[]>().notNull().default([]),
    // Set when the requester wanted their own gender only: only that gender
    // is invited. Fixed at filing, so a later change does not move the game.
    onlyGender: text('only_gender').$type<'male' | 'female'>(),
    spots: integer('spots').notNull(),
    startsAt: instant('starts_at').notNull(),
    location: text('location').notNull(),
    // A specific game or event, written into texts: "watching the texas vs ou game".
    event: text('event'),
    note: text('note'),
    status: text('status').$type<RequestStatus>().notNull().default('open'),
    expiresAt: instant('expires_at').notNull(),
    groupChatId: text('group_chat_id'),
    // When the requester was told everyone available had been asked. Kept in
    // the database so the notice goes out once, even across restarts.
    everyoneAskedAt: instant('everyone_asked_at'),
    // When the organizer last changed the time, place, note or size. The
    // update notice carries it, so after a burst of edits only the last sends.
    updatedAt: instant('updated_at'),
    // The line the group chat was created on; later sends into the chat must use it.
    groupLinePhone: text('group_line_phone'),
    createdAt: instant('created_at').notNull(),
    closedAt: instant('closed_at'),
  },
  (t) => [index('requests_requester_status_idx').on(t.requesterId, t.status)],
);

export const invites = pgTable(
  'invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => requests.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    wave: integer('wave').notNull(),
    // False when they had not listed the activity and were asked to try it.
    // Decides the invite wording, and whether a yes adds the activity to their interests.
    matchedInterest: boolean('matched_interest').notNull().default(true),
    // True when they asked for the same thing and joined this game instead of
    // filing their own. Not an invite, so it does not count toward the daily limit.
    selfJoined: boolean('self_joined').notNull().default(false),
    status: text('status').$type<InviteStatus>().notNull().default('sent'),
    sentAt: instant('sent_at').notNull(),
    respondedAt: instant('responded_at'),
    // When this person was put into the request's group chat. Set once, so a
    // retried job never adds someone twice or repeats their join line.
    addedToGroupAt: instant('added_to_group_at'),
  },
  (t) => [
    // Nobody is invited to the same request twice.
    unique('invites_request_user_unique').on(t.requestId, t.userId),
    // The daily invite cap counts a user's recent invites.
    index('invites_user_sent_idx').on(t.userId, t.sentAt),
  ],
);

export const checkins = pgTable(
  'checkins',
  {
    requestId: uuid('request_id')
      .notNull()
      .references(() => requests.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    askedAt: instant('asked_at').notNull(),
    attended: boolean('attended'),
    answeredAt: instant('answered_at'),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.userId] })],
);

/**
 * Timed and background work: processing an inbound text, the next invite
 * wave, a nudge, a request's expiry. Kept in the database rather than in
 * memory so nothing is lost when the server restarts.
 */
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull(),
    lockKey: text('lock_key'),
    runAt: instant('run_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    lockedAt: instant('locked_at'),
    doneAt: instant('done_at'),
    failedAt: instant('failed_at'),
    lastError: text('last_error'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [index('jobs_due_idx').on(t.runAt), index('jobs_kind_lock_idx').on(t.kind, t.lockKey)],
);

export const flags = pgTable('flags', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  reason: text('reason').notNull(),
  detail: text('detail').notNull(),
  createdAt: instant('created_at').notNull(),
  resolvedAt: instant('resolved_at'),
});
