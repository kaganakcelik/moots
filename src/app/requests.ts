/**
 * The core loop: a request for people, waves of invites, and the group chat.
 *
 *   createRequest -> wave 1 -> (10 min) -> wave 2 -> ... -> settle -> check-in
 *
 * A request is `open` while moots is looking. It is settled exactly once,
 * either the moment the last spot is taken or when its time runs out, and
 * settling is what creates the group chat. The AI can start and cancel a
 * request and record an invite answer; who is invited, how many at a time and
 * who gets a spot are all decided here.
 */
import { casualName, type ActivityId } from '../domain/activities.js';
import { requestExpiry, selectWave } from '../domain/matching.js';
import { deferPastQuietHours, describeWhen, isQuietTime, type QuietHours } from '../domain/time.js';
import type { MeetupRequest, User } from '../domain/types.js';
import * as copy from './copy.js';
import type { Deps } from './deps.js';
import { JOB_KINDS, requestLock } from './jobs.js';
import { sendText } from './outbox.js';

const DAY_MS = 24 * 60 * 60_000;
/** Enough to cover a typo, small enough that one person cannot blast the user base. */
const MAX_OPEN_REQUESTS_PER_USER = 2;
const MAX_SPOTS = 10;
/** "Right now" requests arrive with a start time a little in the past. */
const PAST_TOLERANCE_MS = 10 * 60_000;

function quietHours(deps: Deps): QuietHours {
  const s = deps.settings;
  return { start: s.quietHoursStart, end: s.quietHoursEnd, timeZone: s.timeZone };
}

/**
 * Queues a job for a request under that request's lock key, so its waves,
 * settlement and check-in never run at the same time as each other.
 */
function enqueueForRequest(
  deps: Deps,
  kind: string,
  payload: { requestId: string; wave?: number },
  runAt: Date,
): Promise<string> {
  return deps.store.jobs.enqueue({ kind, payload, runAt, lockKey: requestLock(payload.requestId) });
}

function whenText(deps: Deps, request: MeetupRequest): string {
  return describeWhen(request.startsAt, deps.clock.now(), deps.settings.timeZone);
}

export interface NewRequestInput {
  activity: ActivityId;
  spots: number;
  startsAt: Date;
  location: string;
  note?: string | null;
}

export type CreateRequestResult =
  | {
      ok: true;
      requestId: string;
      /** People who could be invited right now. 0 means the request closed immediately. */
      eligiblePeople: number;
      /**
       * How many of them listed the activity. When 0 but eligiblePeople is not,
       * moots is asking people whether they would try it.
       */
      interestedPeople: number;
      status: 'open' | 'unfilled';
      /**
       * Set when the request was made during quiet hours: invites wait until
       * this time (e.g. "8am today"). Null means invites are going out now.
       */
      invitesHeldUntil: string | null;
    }
  | {
      ok: false;
      reason:
        | 'onboarding_incomplete'
        | 'invalid_spots'
        | 'in_the_past'
        | 'too_far_ahead'
        | 'too_many_open_requests'
        /** It is quiet hours and the event starts before invites could go out. */
        | 'starts_before_quiet_hours_end';
    };

/**
 * Files a request and queues the first wave of invites.
 *
 * If nobody is eligible the request is recorded and closed on the spot, and
 * the result says so, so the AI can tell the user straight away instead of
 * leaving them waiting for a match that cannot happen.
 */
export async function createRequest(
  deps: Deps,
  user: User,
  input: NewRequestInput,
): Promise<CreateRequestResult> {
  const { store, settings } = deps;
  const now = deps.clock.now();

  if (user.onboardingStep !== 'active') return { ok: false, reason: 'onboarding_incomplete' };
  if (!Number.isInteger(input.spots) || input.spots < 1 || input.spots > MAX_SPOTS) {
    return { ok: false, reason: 'invalid_spots' };
  }
  if (input.startsAt.getTime() < now.getTime() - PAST_TOLERANCE_MS) {
    return { ok: false, reason: 'in_the_past' };
  }
  if (input.startsAt.getTime() > now.getTime() + settings.requestMaxAheadMs) {
    return { ok: false, reason: 'too_far_ahead' };
  }
  const open = await store.requests.listOpenByRequester(user.id);
  if (open.length >= MAX_OPEN_REQUESTS_PER_USER) {
    return { ok: false, reason: 'too_many_open_requests' };
  }

  // During quiet hours nobody is invited until morning. Say so up front: a
  // request that would close before then can never be filled, and one that
  // can wait should not be described to the requester as "asking around now".
  const expiresAt = requestExpiry(input.startsAt, now, {
    closeBeforeStartMs: settings.requestCloseBeforeStartMs,
    minOpenMs: settings.requestMinOpenMs,
  });
  const quiet = quietHours(deps);
  const invitesStart = deferPastQuietHours(now, quiet);
  const held = isQuietTime(now, quiet);
  if (held && invitesStart.getTime() >= expiresAt.getTime()) {
    return { ok: false, reason: 'starts_before_quiet_hours_end' };
  }
  const invitesHeldUntil = held ? describeWhen(invitesStart, now, settings.timeZone) : null;

  const request = await store.requests.create({
    requesterId: user.id,
    activity: input.activity,
    spots: input.spots,
    startsAt: input.startsAt,
    location: input.location.trim().slice(0, 80),
    note: input.note?.trim().slice(0, 200) || null,
    expiresAt,
    createdAt: now,
  });

  const candidates = await store.invites.findCandidates(
    request.id,
    new Date(now.getTime() - DAY_MS),
  );
  const askable = candidates.filter((c) => c.invitesLast24h < settings.maxInvitesPerDay);
  const eligible = askable.length;
  const interestedPeople = askable.filter((c) => c.matchesInterest).length;
  if (eligible === 0) {
    await store.requests.close(request.id, 'unfilled', now);
    return {
      ok: true,
      requestId: request.id,
      eligiblePeople: 0,
      interestedPeople: 0,
      status: 'unfilled',
      invitesHeldUntil: null,
    };
  }

  await enqueueForRequest(deps, JOB_KINDS.wave, { requestId: request.id, wave: 1 }, now);
  await enqueueForRequest(deps, JOB_KINDS.settle, { requestId: request.id }, request.expiresAt);
  return {
    ok: true,
    requestId: request.id,
    eligiblePeople: eligible,
    interestedPeople,
    status: 'open',
    invitesHeldUntil,
  };
}

/**
 * Sends one wave of invites and schedules the next. Run by the `wave` job.
 *
 * Waves are how a request for 2 people avoids texting 30: a few are asked,
 * and more only if those few do not fill it.
 */
export async function sendWave(deps: Deps, requestId: string, wave: number): Promise<void> {
  const { store, settings } = deps;
  const now = deps.clock.now();
  const request = await store.requests.findById(requestId);
  if (!request || request.status !== 'open') return;

  // No invites at night. Pick up in the morning if the request is still live then.
  const quiet = quietHours(deps);
  if (isQuietTime(now, quiet)) {
    const morning = deferPastQuietHours(now, quiet);
    if (morning.getTime() < request.expiresAt.getTime()) {
      await enqueueForRequest(deps, JOB_KINDS.wave, { requestId, wave }, morning);
    }
    return;
  }

  // Every spot may already be taken with the settle job still queued behind
  // this one. Asking more people then would only produce "it filled" replies.
  const taken = (await store.invites.listForRequest(requestId)).filter(
    (i) => i.status === 'accepted',
  ).length;
  if (taken >= request.spots) return;

  const candidates = await store.invites.findCandidates(
    requestId,
    new Date(now.getTime() - DAY_MS),
  );
  const picked = selectWave(candidates, {
    waveSize: settings.waveSize,
    maxInvitesPerDay: settings.maxInvitesPerDay,
    firstWave: wave === 1,
    seed: requestId,
  });

  if (picked.length === 0) {
    // Everyone has been asked. Give the last wave a little time to answer,
    // then settle early instead of making the requester wait for the expiry.
    const settleAt = Math.min(
      now.getTime() + settings.requestSettleAfterLastWaveMs,
      request.expiresAt.getTime(),
    );
    await enqueueForRequest(deps, JOB_KINDS.settle, { requestId }, new Date(settleAt));
    return;
  }

  const requester = await store.users.findById(request.requesterId);
  const details = {
    requesterFirstName: requester?.firstName ?? 'someone',
    activity: request.activity,
    spots: request.spots,
    when: whenText(deps, request),
    location: request.location,
  };

  await store.invites.createMany(
    requestId,
    picked.map((c) => ({ userId: c.userId, matchedInterest: c.matchesInterest })),
    wave,
    now,
  );
  for (const candidate of picked) {
    const invitee = await store.users.findById(candidate.userId);
    if (!invitee) continue;
    const text = candidate.matchesInterest ? copy.invite(details) : copy.inviteToTry(details);
    // Invites are always level 0. If someone does not answer, the next wave
    // goes out; nudging people about a game they did not ask for gets the
    // number blocked.
    await sendText(deps, invitee, text, {
      kind: 'invite',
      level: 0,
      requestId,
      idempotencyKey: `invite:${requestId}:${invitee.id}`,
    });
  }

  const nextAt = new Date(now.getTime() + settings.waveIntervalMs);
  if (nextAt.getTime() < request.expiresAt.getTime()) {
    await enqueueForRequest(deps, JOB_KINDS.wave, { requestId, wave: wave + 1 }, nextAt);
  }
}

export type InviteResponseResult =
  | { ok: true; outcome: 'accepted'; groupChat: 'being_created' | 'when_spots_fill_or_time_is_up' }
  | { ok: true; outcome: 'declined' }
  | { ok: false; reason: 'no_invite' | 'full' | 'closed' };

/** Records a yes or no to an invite. A yes takes a spot only if one is left. */
export async function respondToInvite(
  deps: Deps,
  user: User,
  requestId: string,
  accept: boolean,
): Promise<InviteResponseResult> {
  const { store } = deps;
  const now = deps.clock.now();
  const invite = await store.invites.find(requestId, user.id);
  if (!invite) return { ok: false, reason: 'no_invite' };

  if (!accept) {
    if (invite.status === 'sent')
      await store.invites.setStatus(requestId, user.id, 'declined', now);
    return { ok: true, outcome: 'declined' };
  }

  // They were asked whether they would try this and said yes, so it is one of
  // their interests now, whether or not a spot is still free.
  if (!invite.matchedInterest) await addInterest(deps, user, requestId);

  const result = await store.invites.accept(requestId, user.id, now);
  if (result.outcome !== 'accepted') return { ok: false, reason: result.outcome };

  if (result.filled) {
    // Settled by a separate job so that a messaging failure while creating the
    // group chat is retried on its own, without re-running this conversation.
    await enqueueForRequest(deps, JOB_KINDS.settle, { requestId }, now);
    return { ok: true, outcome: 'accepted', groupChat: 'being_created' };
  }

  // Let the requester know it is working while spots remain.
  const request = await store.requests.findById(requestId);
  const requester = request && (await store.users.findById(request.requesterId));
  if (request && requester && invite.status !== 'accepted') {
    const accepted = (await store.invites.listForRequest(requestId)).filter(
      (i) => i.status === 'accepted',
    ).length;
    await sendText(
      deps,
      requester,
      copy.progress(user.firstName ?? 'someone', request.spots - accepted, request.activity),
      {
        kind: 'template',
        level: 0,
        requestId,
        idempotencyKey: `progress:${requestId}:${user.id}`,
      },
    );
  }
  return { ok: true, outcome: 'accepted', groupChat: 'when_spots_fill_or_time_is_up' };
}

/** Adds a request's activity to a user's interests, keeping the rest. */
async function addInterest(deps: Deps, user: User, requestId: string): Promise<void> {
  const request = await deps.store.requests.findById(requestId);
  if (!request) return;
  const interests = await deps.store.users.getInterests(user.id);
  if (interests.activities.includes(request.activity)) return;
  await deps.store.users.setInterests(user.id, {
    ...interests,
    activities: [...interests.activities, request.activity],
  });
}

/**
 * Stops looking and finishes a request. Run by the `settle` job.
 *
 * Safe to run more than once and safe to retry: closing happens once (the
 * database refuses a second close), and creating the group chat is skipped if
 * it already exists. With at least one yes, a group is made even if not every
 * spot filled, since a smaller game beats none.
 */
export async function settleRequest(deps: Deps, requestId: string): Promise<void> {
  const { store, settings } = deps;
  const now = deps.clock.now();
  let request = await store.requests.findById(requestId);
  if (!request) return;

  const accepted = (await store.invites.listForRequest(requestId)).filter(
    (i) => i.status === 'accepted',
  );
  const requester = await store.users.findById(request.requesterId);
  if (!requester) return;

  if (request.status === 'open') {
    const status =
      accepted.length >= request.spots ? 'filled' : accepted.length > 0 ? 'partial' : 'unfilled';
    const closedNow = await store.requests.close(requestId, status, now);
    await store.invites.markUnansweredMissed(requestId);
    if (closedNow && status === 'unfilled') {
      await sendText(deps, requester, copy.unfilled(request.activity, whenText(deps, request)), {
        kind: 'template',
        level: 0,
        requestId,
        idempotencyKey: `unfilled:${requestId}`,
      });
    }
    request = (await store.requests.findById(requestId)) ?? request;
  }

  const needsGroup = request.status === 'filled' || request.status === 'partial';
  if (!needsGroup || request.groupChatId) return;

  const joiners = (
    await Promise.all(accepted.map((invite) => store.users.findById(invite.userId)))
  ).filter((u): u is User => u !== null);
  const members = [requester, ...joiners];

  const chatId = await deps.messaging.createGroupChat(
    members.map((m) => m.phone),
    copy.groupIntro(
      members.map((m) => m.firstName ?? 'someone'),
      request.activity,
      whenText(deps, request),
      request.location,
    ),
    `group:${requestId}`,
    // Created on the requester's line: they started this, so the chat comes from the number they know.
    requester.linePhone,
  );
  await store.requests.setGroupChat(requestId, chatId, requester.linePhone);
  await enqueueForRequest(
    deps,
    JOB_KINDS.checkin,
    { requestId },
    new Date(request.startsAt.getTime() + settings.checkinAfterStartMs),
  );
}

export type CancelRequestResult =
  { ok: true } | { ok: false; reason: 'not_found' | 'not_yours' | 'already_closed' };

/** Calls off a request. People who had already said yes are told. */
export async function cancelRequest(
  deps: Deps,
  user: User,
  requestId: string,
): Promise<CancelRequestResult> {
  const { store } = deps;
  const request = await store.requests.findById(requestId);
  if (!request) return { ok: false, reason: 'not_found' };
  if (request.requesterId !== user.id) return { ok: false, reason: 'not_yours' };

  const closed = await store.requests.close(requestId, 'cancelled', deps.clock.now());
  if (!closed) return { ok: false, reason: 'already_closed' };

  const invites = await store.invites.listForRequest(requestId);
  await store.invites.markUnansweredMissed(requestId);
  for (const invite of invites.filter((i) => i.status === 'accepted')) {
    const invitee = await store.users.findById(invite.userId);
    if (!invitee) continue;
    await sendText(
      deps,
      invitee,
      copy.cancelled(user.firstName ?? 'someone', request.activity, whenText(deps, request)),
      {
        kind: 'template',
        level: 0,
        requestId,
        idempotencyKey: `cancelled:${requestId}:${invitee.id}`,
      },
    );
  }
  return { ok: true };
}

/**
 * Asks everyone in a settled meetup whether it happened. Run by the `checkin`
 * job a couple of hours after the start time. The answers are the only
 * show-up data the product has.
 */
export async function sendCheckins(deps: Deps, requestId: string): Promise<void> {
  const { store } = deps;
  const request = await store.requests.findById(requestId);
  if (!request || !request.groupChatId) return;

  const accepted = (await store.invites.listForRequest(requestId)).filter(
    (i) => i.status === 'accepted',
  );
  const memberIds = [request.requesterId, ...accepted.map((i) => i.userId)];
  await store.checkins.createMany(requestId, memberIds, deps.clock.now());

  for (const id of memberIds) {
    const member = await store.users.findById(id);
    if (!member) continue;
    await sendText(deps, member, copy.checkin(request.activity, request.location), {
      kind: 'template',
      level: 1,
      requestId,
      idempotencyKey: `checkin:${requestId}:${id}`,
    });
  }
}

export type CheckinAnswerResult = { ok: true } | { ok: false; reason: 'no_pending_checkin' };

/** Records whether a user made it to a meetup they were asked about. */
export async function answerCheckin(
  deps: Deps,
  user: User,
  requestId: string,
  attended: boolean,
): Promise<CheckinAnswerResult> {
  const recorded = await deps.store.checkins.answer(requestId, user.id, attended, deps.clock.now());
  return recorded ? { ok: true } : { ok: false, reason: 'no_pending_checkin' };
}

/** A one-line description of a request for the agent's context. */
export function summarizeRequest(deps: Deps, request: MeetupRequest) {
  return {
    request_id: request.id,
    activity: request.activity,
    activity_casual: casualName(request.activity),
    people_needed: request.spots,
    when: whenText(deps, request),
    location: request.location,
  };
}
