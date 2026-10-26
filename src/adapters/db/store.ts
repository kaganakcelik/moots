/**
 * The Postgres implementation of the storage port.
 *
 * All SQL in the project lives in this file. Each method is a single query or
 * a single transaction, and the methods map one-to-one onto `ports/store.ts`.
 */
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, max, ne, or } from 'drizzle-orm';
import { categoryOf } from '../../domain/activities.js';
import type { Candidate, Invite, MeetupRequest, Message, User } from '../../domain/types.js';
import type {
  AcceptResult,
  AdminRequestRow,
  AdminStore,
  CheckinStore,
  FlagStore,
  InboxStore,
  InviteStore,
  JobStore,
  MessageStore,
  Metrics,
  RequestStore,
  Store,
  UserStore,
  VerificationStore,
} from '../../ports/store.js';
import type { Db } from './client.js';
import {
  checkins,
  emailVerifications,
  flags,
  inboundEvents,
  invites,
  jobs,
  messages,
  requests,
  userInterests,
  userOtherInterests,
  users,
} from './schema.js';

/** A job claimed longer ago than this is assumed to belong to a crashed worker. */
const STALE_LOCK_MS = 10 * 60_000;

/** Drizzle returns `undefined` for "no row"; the ports use `null`. */
const first = <T>(rows: T[]): T | null => rows[0] ?? null;

function must<T>(row: T | undefined, what: string): T {
  if (row === undefined) throw new Error(`${what}: expected a row, got none`);
  return row;
}

function userStore(db: Db): UserStore {
  const findByPhone = async (phone: string): Promise<User | null> =>
    first(await db.select().from(users).where(eq(users.phone, phone)));

  return {
    findByPhone,
    findById: async (id) => first(await db.select().from(users).where(eq(users.id, id))),
    findByEmail: async (email) =>
      first(await db.select().from(users).where(eq(users.email, email))),

    async findOrCreateByPhone(phone, at) {
      // `onConflictDoNothing` makes this safe if two events for a brand-new
      // number are handled at the same moment.
      const inserted = await db
        .insert(users)
        .values({ phone, createdAt: at })
        .onConflictDoNothing({ target: users.phone })
        .returning();
      if (inserted[0]) return { user: inserted[0], created: true };
      return {
        user: must((await findByPhone(phone)) ?? undefined, 'user by phone'),
        created: false,
      };
    },

    async update(id, patch) {
      const rows = await db.update(users).set(patch).where(eq(users.id, id)).returning();
      return must(rows[0], 'user update');
    },

    async getInterests(userId) {
      const [listed, other] = await Promise.all([
        db.select().from(userInterests).where(eq(userInterests.userId, userId)),
        db.select().from(userOtherInterests).where(eq(userOtherInterests.userId, userId)),
      ]);
      return { categories: listed.map((r) => r.category), other: other.map((r) => r.label) };
    },

    async setInterests(userId, interests) {
      await db.transaction(async (tx) => {
        await tx.delete(userInterests).where(eq(userInterests.userId, userId));
        await tx.delete(userOtherInterests).where(eq(userOtherInterests.userId, userId));
        const categories = [...new Set(interests.categories)];
        const other = [...new Set(interests.other)];
        if (categories.length > 0) {
          await tx
            .insert(userInterests)
            .values(categories.map((category) => ({ userId, category })));
        }
        if (other.length > 0) {
          await tx.insert(userOtherInterests).values(other.map((label) => ({ userId, label })));
        }
      });
    },

    async listOtherInterestLabels(limit) {
      const rows = await db
        .select({ label: userOtherInterests.label, n: count() })
        .from(userOtherInterests)
        .groupBy(userOtherInterests.label)
        .orderBy(desc(count()))
        .limit(limit);
      return rows.map((r) => r.label);
    },
  };
}

function verificationStore(db: Db): VerificationStore {
  return {
    async create(v) {
      await db.insert(emailVerifications).values(v);
    },
    findByTokenHash: async (tokenHash) =>
      first(
        await db
          .select()
          .from(emailVerifications)
          .where(eq(emailVerifications.tokenHash, tokenHash)),
      ),
    latestPendingForUser: async (userId) =>
      first(
        await db
          .select()
          .from(emailVerifications)
          .where(and(eq(emailVerifications.userId, userId), isNull(emailVerifications.usedAt)))
          .orderBy(desc(emailVerifications.createdAt))
          .limit(1),
      ),
    async countCreatedSince(userId, since) {
      const rows = await db
        .select({ n: count() })
        .from(emailVerifications)
        .where(
          and(eq(emailVerifications.userId, userId), gte(emailVerifications.createdAt, since)),
        );
      return rows[0]?.n ?? 0;
    },
    async markUsed(id, at) {
      await db.update(emailVerifications).set({ usedAt: at }).where(eq(emailVerifications.id, id));
    },
    async expireAllForUser(userId, at) {
      await db
        .update(emailVerifications)
        .set({ expiresAt: at })
        .where(and(eq(emailVerifications.userId, userId), isNull(emailVerifications.usedAt)));
    },
  };
}

function messageStore(db: Db): MessageStore {
  return {
    async insert(m) {
      const rows = await db
        .insert(messages)
        .values({ ...m, followUpLevel: m.followUpLevel ?? 0 })
        .returning();
      return must(rows[0], 'message insert');
    },
    findById: async (id) => first(await db.select().from(messages).where(eq(messages.id, id))),
    async recent(userId, limit) {
      const rows: Message[] = await db
        .select()
        .from(messages)
        .where(eq(messages.userId, userId))
        .orderBy(desc(messages.seq))
        .limit(limit);
      return rows.reverse();
    },
    latest: async (userId) =>
      first(
        await db
          .select()
          .from(messages)
          .where(eq(messages.userId, userId))
          .orderBy(desc(messages.seq))
          .limit(1),
      ),
    async countInboundSince(userId, since) {
      const rows = await db
        .select({ n: count() })
        .from(messages)
        .where(
          and(
            eq(messages.userId, userId),
            eq(messages.direction, 'inbound'),
            gte(messages.createdAt, since),
          ),
        );
      return rows[0]?.n ?? 0;
    },
  };
}

function requestStore(db: Db): RequestStore {
  return {
    async create(r) {
      const rows = await db.insert(requests).values(r).returning();
      return must(rows[0], 'request insert');
    },
    findById: async (id) => first(await db.select().from(requests).where(eq(requests.id, id))),
    listOpenByRequester: (userId) =>
      db
        .select()
        .from(requests)
        .where(and(eq(requests.requesterId, userId), eq(requests.status, 'open')))
        .orderBy(asc(requests.startsAt)),
    async countCreatedByRequesterSince(userId, since) {
      const rows = await db
        .select({ n: count() })
        .from(requests)
        .where(and(eq(requests.requesterId, userId), gte(requests.createdAt, since)));
      return rows[0]?.n ?? 0;
    },
    listLiveByRequesterStartingBetween: (userId, from, to) =>
      db
        .select()
        .from(requests)
        .where(
          and(
            eq(requests.requesterId, userId),
            inArray(requests.status, ['open', 'filled']),
            gte(requests.startsAt, from),
            lte(requests.startsAt, to),
          ),
        ),
    async close(id, status, at) {
      // The `status = 'open'` condition is what makes closing happen once.
      const rows = await db
        .update(requests)
        .set({ status, closedAt: at })
        .where(and(eq(requests.id, id), eq(requests.status, 'open')))
        .returning({ id: requests.id });
      return rows.length > 0;
    },
    async cancel(id, at) {
      const rows = await db
        .update(requests)
        .set({ status: 'cancelled', closedAt: at })
        .where(and(eq(requests.id, id), inArray(requests.status, ['open', 'filled'])))
        .returning({ id: requests.id });
      return rows.length > 0;
    },
    listOpenForActivityStartingBetween: (activity, from, to) =>
      db
        .select()
        .from(requests)
        .where(
          and(
            eq(requests.activity, activity),
            eq(requests.status, 'open'),
            gte(requests.startsAt, from),
            lte(requests.startsAt, to),
          ),
        )
        .orderBy(asc(requests.createdAt)),
    listUpcomingByRequester: (userId, from) =>
      db
        .select()
        .from(requests)
        .where(
          and(
            eq(requests.requesterId, userId),
            inArray(requests.status, ['open', 'filled']),
            gte(requests.startsAt, from),
          ),
        )
        .orderBy(asc(requests.startsAt)),
    async update(id, patch) {
      const rows = await db.update(requests).set(patch).where(eq(requests.id, id)).returning();
      return must(rows[0], 'request update');
    },
    async markEveryoneAsked(id, at) {
      const rows = await db
        .update(requests)
        .set({ everyoneAskedAt: at })
        .where(and(eq(requests.id, id), isNull(requests.everyoneAskedAt)))
        .returning({ id: requests.id });
      return rows.length > 0;
    },
    async reopen(id) {
      const rows = await db
        .update(requests)
        .set({ status: 'open', closedAt: null })
        .where(and(eq(requests.id, id), eq(requests.status, 'filled')))
        .returning({ id: requests.id });
      return rows.length > 0;
    },
    async setGroupChat(id, groupChatId, linePhone) {
      await db
        .update(requests)
        .set({ groupChatId, groupLinePhone: linePhone })
        .where(eq(requests.id, id));
    },
  };
}

function inviteStore(db: Db): InviteStore {
  return {
    async createMany(requestId, invitees, wave, sentAt) {
      if (invitees.length === 0) return;
      await db
        .insert(invites)
        .values(
          invitees.map(({ userId, matchedInterest, selfJoined }) => ({
            requestId,
            userId,
            wave,
            matchedInterest,
            selfJoined: selfJoined ?? false,
            sentAt,
          })),
        )
        .onConflictDoNothing();
    },

    listForRequest: (requestId) =>
      db
        .select()
        .from(invites)
        .where(eq(invites.requestId, requestId))
        .orderBy(asc(invites.sentAt)),

    async listOpenForUser(userId) {
      const rows = await db
        .select({ invite: invites, request: requests, requesterFirstName: users.firstName })
        .from(invites)
        .innerJoin(requests, eq(invites.requestId, requests.id))
        .innerJoin(users, eq(requests.requesterId, users.id))
        .where(
          and(eq(invites.userId, userId), eq(invites.status, 'sent'), eq(requests.status, 'open')),
        )
        .orderBy(asc(requests.startsAt));
      return rows satisfies { invite: Invite; request: MeetupRequest }[];
    },

    async listRecentlyClosedForUser(userId, since) {
      const rows = await db
        .select({ invite: invites, request: requests, requesterFirstName: users.firstName })
        .from(invites)
        .innerJoin(requests, eq(invites.requestId, requests.id))
        .innerJoin(users, eq(requests.requesterId, users.id))
        .where(
          and(
            eq(invites.userId, userId),
            eq(invites.status, 'missed'),
            ne(requests.status, 'open'),
            gte(invites.sentAt, since),
          ),
        )
        .orderBy(desc(invites.sentAt));
      return rows satisfies { invite: Invite; request: MeetupRequest }[];
    },

    async listAcceptedForUser(userId) {
      const rows = await db
        .select({ invite: invites, request: requests, requesterFirstName: users.firstName })
        .from(invites)
        .innerJoin(requests, eq(invites.requestId, requests.id))
        .innerJoin(users, eq(requests.requesterId, users.id))
        .where(and(eq(invites.userId, userId), eq(invites.status, 'accepted')));
      return rows satisfies { invite: Invite; request: MeetupRequest }[];
    },

    async reopenMissed(requestId) {
      await db
        .update(invites)
        .set({ status: 'sent' })
        .where(and(eq(invites.requestId, requestId), eq(invites.status, 'missed')));
    },

    find: async (requestId, userId) =>
      first(
        await db
          .select()
          .from(invites)
          .where(and(eq(invites.requestId, requestId), eq(invites.userId, userId))),
      ),

    async findCandidates(requestId, since, now) {
      const request = first(await db.select().from(requests).where(eq(requests.id, requestId)));
      if (!request) return [];

      const alreadyInvited = db
        .select({ userId: invites.userId })
        .from(invites)
        .where(eq(invites.requestId, requestId));

      // Everyone who could be asked.
      const eligible = await db
        .select({ userId: users.id })
        .from(users)
        .where(
          and(
            eq(users.onboardingStep, 'active'),
            isNull(users.optedOutAt),
            or(isNull(users.restrictedUntil), lte(users.restrictedUntil, now)),
            // A same-gender game asks only that gender. A mixed one asks only
            // people fine with mixed, so nobody who wanted their own gender
            // lands in a mixed group. Not asked yet counts as fine with mixed.
            request.onlyGender
              ? eq(users.gender, request.onlyGender)
              : or(isNull(users.genderPreference), ne(users.genderPreference, 'same')),
            ne(users.id, request.requesterId),
          ),
        );
      // Who counts as a match: people who listed the activity or, for an
      // off-list one, people whose typed interests were judged to fit it.
      const matchRows =
        request.activity === 'other'
          ? request.interestLabels.length === 0
            ? []
            : await db
                .select({ userId: userOtherInterests.userId })
                .from(userOtherInterests)
                .where(inArray(userOtherInterests.label, request.interestLabels))
          : await db
              .select({ userId: userInterests.userId })
              .from(userInterests)
              .where(eq(userInterests.category, categoryOf(request.activity)));
      const invited = new Set((await alreadyInvited).map((r) => r.userId));
      const matches = new Set(matchRows.map((r) => r.userId));
      const ids = eligible.map((r) => r.userId).filter((id) => !invited.has(id));
      if (ids.length === 0) return [];

      // Games they joined on their own were not invites, so they count toward neither.
      const [recent, last] = await Promise.all([
        db
          .select({ userId: invites.userId, n: count() })
          .from(invites)
          .where(
            and(
              inArray(invites.userId, ids),
              gte(invites.sentAt, since),
              eq(invites.selfJoined, false),
            ),
          )
          .groupBy(invites.userId),
        db
          .select({ userId: invites.userId, at: max(invites.sentAt) })
          .from(invites)
          .where(and(inArray(invites.userId, ids), eq(invites.selfJoined, false)))
          .groupBy(invites.userId),
      ]);
      const recentBy = new Map(recent.map((r) => [r.userId, r.n]));
      const lastBy = new Map(last.map((r) => [r.userId, r.at]));

      return ids.map((userId): Candidate => ({
        userId,
        matchesInterest: matches.has(userId),
        invitesLast24h: recentBy.get(userId) ?? 0,
        lastInvitedAt: lastBy.get(userId) ?? null,
      }));
    },

    async accept(requestId, userId, at): Promise<AcceptResult> {
      return db.transaction(async (tx) => {
        // Locking the request row serializes everyone answering this request.
        const request = first(
          await tx.select().from(requests).where(eq(requests.id, requestId)).for('update'),
        );
        if (!request || request.status !== 'open') return { outcome: 'closed' };

        const invite = first(
          await tx
            .select()
            .from(invites)
            .where(and(eq(invites.requestId, requestId), eq(invites.userId, userId))),
        );
        if (!invite) return { outcome: 'closed' };

        const taken =
          (
            await tx
              .select({ n: count() })
              .from(invites)
              .where(and(eq(invites.requestId, requestId), eq(invites.status, 'accepted')))
          )[0]?.n ?? 0;

        // Saying yes twice is harmless and does not take a second spot.
        if (invite.status === 'accepted') {
          return { outcome: 'accepted', filled: taken >= request.spots };
        }
        if (taken >= request.spots) return { outcome: 'full' };

        await tx
          .update(invites)
          .set({ status: 'accepted', respondedAt: at })
          .where(eq(invites.id, invite.id));
        return { outcome: 'accepted', filled: taken + 1 >= request.spots };
      });
    },

    async setStatus(requestId, userId, status, at) {
      await db
        .update(invites)
        .set({ status, respondedAt: at })
        .where(and(eq(invites.requestId, requestId), eq(invites.userId, userId)));
    },

    async markAddedToGroup(requestId, userId, at) {
      await db
        .update(invites)
        .set({ addedToGroupAt: at })
        .where(and(eq(invites.requestId, requestId), eq(invites.userId, userId)));
    },

    async markUnansweredMissed(requestId) {
      await db
        .update(invites)
        .set({ status: 'missed' })
        .where(and(eq(invites.requestId, requestId), eq(invites.status, 'sent')));
    },
  };
}

function checkinStore(db: Db): CheckinStore {
  return {
    async createMany(requestId, userIds, askedAt) {
      if (userIds.length === 0) return;
      await db
        .insert(checkins)
        .values(userIds.map((userId) => ({ requestId, userId, askedAt })))
        .onConflictDoNothing();
    },
    listPendingForUser: (userId) =>
      db
        .select({
          requestId: checkins.requestId,
          userId: checkins.userId,
          attended: checkins.attended,
        })
        .from(checkins)
        .where(and(eq(checkins.userId, userId), isNull(checkins.answeredAt)))
        .orderBy(desc(checkins.askedAt)),
    async answer(requestId, userId, attended, at) {
      const rows = await db
        .update(checkins)
        .set({ attended, answeredAt: at })
        .where(and(eq(checkins.requestId, requestId), eq(checkins.userId, userId)))
        .returning({ userId: checkins.userId });
      return rows.length > 0;
    },
  };
}

function jobStore(db: Db): JobStore {
  const pending = and(isNull(jobs.doneAt), isNull(jobs.failedAt));
  return {
    async enqueue(job) {
      const rows = await db
        .insert(jobs)
        .values({
          kind: job.kind,
          payload: job.payload,
          runAt: job.runAt,
          lockKey: job.lockKey ?? null,
        })
        .returning({ id: jobs.id });
      return must(rows[0], 'job insert').id;
    },

    async claimDue(now, limit) {
      const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
      return db.transaction(async (tx) => {
        const due = await tx
          .select()
          .from(jobs)
          .where(
            and(
              pending,
              lte(jobs.runAt, now),
              or(isNull(jobs.lockedAt), lt(jobs.lockedAt, staleBefore)),
            ),
          )
          .orderBy(asc(jobs.runAt), asc(jobs.createdAt))
          .limit(limit)
          // SKIP LOCKED lets several workers poll without blocking each other.
          .for('update', { skipLocked: true });
        if (due.length === 0) return [];
        await tx
          .update(jobs)
          .set({ lockedAt: now })
          .where(
            inArray(
              jobs.id,
              due.map((j) => j.id),
            ),
          );
        return due;
      });
    },

    async complete(id, at) {
      await db.update(jobs).set({ doneAt: at, lockedAt: null }).where(eq(jobs.id, id));
    },

    async fail(id, error, retryAt, at) {
      const current = first(await db.select().from(jobs).where(eq(jobs.id, id)));
      await db
        .update(jobs)
        .set({
          attempts: (current?.attempts ?? 0) + 1,
          lastError: error.slice(0, 2000),
          lockedAt: null,
          ...(retryAt ? { runAt: retryAt } : { failedAt: at }),
        })
        .where(eq(jobs.id, id));
    },

    async hasPending(kind, lockKey) {
      const rows = await db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(pending, eq(jobs.kind, kind), eq(jobs.lockKey, lockKey)))
        .limit(1);
      return rows.length > 0;
    },

    async cancel(kind, lockKey, at) {
      const rows = await db
        .update(jobs)
        .set({ doneAt: at, lastError: 'cancelled' })
        .where(and(pending, eq(jobs.kind, kind), eq(jobs.lockKey, lockKey)))
        .returning({ id: jobs.id });
      return rows.length;
    },

    async reschedule(id, runAt) {
      await db.update(jobs).set({ runAt, lockedAt: null }).where(eq(jobs.id, id));
    },
  };
}

function inboxStore(db: Db): InboxStore {
  return {
    async insertIfNew(eventId, payload, at) {
      const rows = await db
        .insert(inboundEvents)
        .values({ id: eventId, payload, receivedAt: at })
        .onConflictDoNothing()
        .returning({ id: inboundEvents.id });
      return rows.length > 0;
    },
  };
}

function flagStore(db: Db): FlagStore {
  return {
    async create(flag) {
      await db.insert(flags).values({
        userId: flag.userId,
        reason: flag.reason,
        detail: flag.detail.slice(0, 4000),
        createdAt: flag.at,
      });
    },
    listOpen: () =>
      db
        .select({
          id: flags.id,
          userId: flags.userId,
          reason: flags.reason,
          detail: flags.detail,
          createdAt: flags.createdAt,
        })
        .from(flags)
        .where(isNull(flags.resolvedAt))
        .orderBy(desc(flags.createdAt)),
  };
}

function adminStore(db: Db): AdminStore {
  return {
    async listUsers({ step, limit }) {
      const stats = db
        .select({
          userId: messages.userId,
          last: max(messages.createdAt).as('last'),
          n: count().as('n'),
        })
        .from(messages)
        .groupBy(messages.userId)
        .as('stats');
      const rows = await db
        .select({ user: users, last: stats.last, n: stats.n })
        .from(users)
        .leftJoin(stats, eq(stats.userId, users.id))
        .where(step ? eq(users.onboardingStep, step) : undefined)
        .orderBy(desc(users.createdAt))
        .limit(limit);
      const ids = rows.map((r) => r.user.id);
      const [listed, other] = ids.length
        ? await Promise.all([
            db
              .select({ userId: userInterests.userId, label: userInterests.category })
              .from(userInterests)
              .where(inArray(userInterests.userId, ids)),
            db
              .select({ userId: userOtherInterests.userId, label: userOtherInterests.label })
              .from(userOtherInterests)
              .where(inArray(userOtherInterests.userId, ids)),
          ])
        : [[], []];
      const interests = new Map<string, string[]>();
      for (const row of [...listed, ...other]) {
        interests.set(row.userId, [...(interests.get(row.userId) ?? []), row.label]);
      }
      return rows.map((r) => ({
        user: r.user,
        interests: interests.get(r.user.id) ?? [],
        // A subquery's aggregate can come back as text, not a Date.
        lastMessageAt: r.last ? new Date(r.last) : null,
        messageCount: Number(r.n ?? 0),
      }));
    },

    recentMessages: (limit) =>
      db
        .select({ message: messages, firstName: users.firstName, phone: users.phone })
        .from(messages)
        .innerJoin(users, eq(messages.userId, users.id))
        .orderBy(desc(messages.seq))
        .limit(limit),

    async listRequests({ closedSince, requesterId, limit }) {
      const rows = await db
        .select({ request: requests, requesterFirstName: users.firstName })
        .from(requests)
        .innerJoin(users, eq(requests.requesterId, users.id))
        .where(
          and(
            or(eq(requests.status, 'open'), gte(requests.startsAt, closedSince)),
            requesterId ? eq(requests.requesterId, requesterId) : undefined,
          ),
        )
        .orderBy(desc(requests.startsAt))
        .limit(limit);
      const ids = rows.map((r) => r.request.id);
      const inviteRows = ids.length
        ? await db
            .select({ invite: invites, firstName: users.firstName })
            .from(invites)
            .innerJoin(users, eq(invites.userId, users.id))
            .where(inArray(invites.requestId, ids))
            .orderBy(asc(invites.sentAt))
        : [];
      return rows.map((r): AdminRequestRow => ({
        ...r,
        invites: inviteRows.filter((i) => i.invite.requestId === r.request.id),
      }));
    },

    listInvitesForUser: (userId, limit) =>
      db
        .select({ invite: invites, request: requests, requesterFirstName: users.firstName })
        .from(invites)
        .innerJoin(requests, eq(invites.requestId, requests.id))
        .innerJoin(users, eq(requests.requesterId, users.id))
        .where(eq(invites.userId, userId))
        .orderBy(desc(invites.sentAt))
        .limit(limit),
  };
}

/** Counts used by GET /admin/metrics. See docs/operations.md for how to read them. */
async function metrics(db: Db): Promise<Metrics> {
  const [allUsers, requestRows, inviteRows, checkinRows, flagRows] = await Promise.all([
    db
      .select({
        verifiedAt: users.emailVerifiedAt,
        step: users.onboardingStep,
        optedOutAt: users.optedOutAt,
      })
      .from(users),
    db.select({ status: requests.status, n: count() }).from(requests).groupBy(requests.status),
    db.select({ status: invites.status, n: count() }).from(invites).groupBy(invites.status),
    db.select({ attended: checkins.attended, answeredAt: checkins.answeredAt }).from(checkins),
    db.select({ n: count() }).from(flags).where(isNull(flags.resolvedAt)),
  ]);

  const result: Metrics = {
    users: {
      total: allUsers.length,
      verified: allUsers.filter((u) => u.verifiedAt).length,
      onboarded: allUsers.filter((u) => u.step === 'active').length,
      optedOut: allUsers.filter((u) => u.optedOutAt).length,
    },
    requests: { open: 0, filled: 0, partial: 0, unfilled: 0, cancelled: 0 },
    invites: { sent: 0, accepted: 0, declined: 0, missed: 0 },
    checkins: {
      asked: checkinRows.length,
      answered: checkinRows.filter((c) => c.answeredAt).length,
      attended: checkinRows.filter((c) => c.attended).length,
    },
    openFlags: flagRows[0]?.n ?? 0,
  };
  for (const r of requestRows) result.requests[r.status] = r.n;
  for (const r of inviteRows) result.invites[r.status] = r.n;
  return result;
}

/** Builds the storage port on top of a database connection. */
export function createStore(db: Db): Store {
  return {
    users: userStore(db),
    verifications: verificationStore(db),
    messages: messageStore(db),
    requests: requestStore(db),
    invites: inviteStore(db),
    checkins: checkinStore(db),
    jobs: jobStore(db),
    inbox: inboxStore(db),
    flags: flagStore(db),
    admin: adminStore(db),
    metrics: () => metrics(db),
  };
}
