/**
 * The core loop: a request for people, waves of invites, and the group chat.
 *
 *   createRequest -> wave 1 -> (10 min) -> wave 2 -> ... until full or start
 *   first yes -> group chat created; each later yes -> added to it
 *   full or start time -> closed -> check-in
 *
 * A request is `open` while moots is looking, which is until every spot is
 * taken or the event starts. The group chat starts at the first yes and grows
 * as people join, while waves keep inviting more. Closing happens exactly
 * once. The AI can start and cancel a request and record an invite answer;
 * who is invited, how many at a time and who gets a spot are decided here.
 */
import {
  activityPhrase,
  categoryOf,
  takesEvent,
  type RequestActivity,
} from '../domain/activities.js';
import { requestExpiry, selectWave } from '../domain/matching.js';
import { canJoinGame, requestOnlyGender } from '../domain/gender.js';
import { cleanRequestText } from '../domain/requestText.js';
import { isRestricted } from '../domain/restriction.js';
import {
  deferPastQuietHours,
  describeWhen,
  isQuietTime,
  isSameLocalDay,
  type QuietHours,
} from '../domain/time.js';
import type { MeetupRequest, User } from '../domain/types.js';
import * as copy from './copy.js';
import type { Deps } from './deps.js';
import { JOB_KINDS, requestLock } from './jobs.js';
import { screenForOthers } from './moderation.js';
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
  payload: { requestId: string; wave?: number; updatedAt?: string },
  runAt: Date,
): Promise<string> {
  return deps.store.jobs.enqueue({ kind, payload, runAt, lockKey: requestLock(payload.requestId) });
}

/** When a request starts, as texts say it: "7pm tonight", "saturday at 2:30pm". */
export function whenText(deps: Deps, request: MeetupRequest): string {
  return describeWhen(request.startsAt, deps.clock.now(), deps.settings.timeZone);
}

/** Longest name for an off-list activity ("a jam session"). */
const CUSTOM_ACTIVITY_MAX_CHARS = 40;
/** How many typed interests the content check is shown when matching an off-list activity. */
const INTEREST_LABELS_OFFERED = 300;

export interface NewRequestInput {
  activity: RequestActivity;
  /** Required for activity "other": what it is, as invites should say it ("a jam session"). */
  customActivity?: string | null;
  spots: number;
  startsAt: Date;
  location: string;
  /** A specific game or event. Kept only for activities that take one. */
  event?: string | null;
  note?: string | null;
  /**
   * File it even if someone else already has the same activity going that
   * day. Set once they have been offered that game and want their own.
   */
  fileAnyway?: boolean;
}

/** Someone else's open game, as offered to a person about to file the same thing. */
export type SimilarGame = ReturnType<typeof summarizeRequest> & {
  organizer: string;
  spots_left: number;
  /** They already have an unanswered invite to it. */
  already_invited: boolean;
};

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
        /** The team has restricted them. */
        | 'restricted'
        | 'invalid_spots'
        | 'in_the_past'
        | 'too_far_ahead'
        | 'too_many_open_requests'
        /** They filed the daily maximum in the last 24 hours, cancelled ones included. */
        | 'too_many_requests'
        /** They already have this going: same activity, starting within half an hour. See `existing`. */
        | 'duplicate_request'
        /** It is quiet hours and the event starts before invites could go out. */
        | 'starts_before_quiet_hours_end'
        /** Activity "other" with no name for what it is. */
        | 'missing_custom_activity'
        /** Something they typed cannot be sent to other students. See `field` and `problem`. */
        | 'not_allowed'
        /** The content check could not run. Nothing was filed; they can try again shortly. */
        | 'check_unavailable'
        /**
         * Their UT email is not verified yet. The plan passed every check and
         * is held; it is filed as soon as they verify. Nothing was sent.
         */
        | 'verify_first'
        /**
         * Someone else already has this activity going the same day with
         * spots left. Nothing was filed. See `games`, earliest filed first.
         */
        | 'similar_game_open';
      /** For similar_game_open: the games they could join instead. */
      games?: SimilarGame[];
      /** For duplicate_request: the request they already have, as the AI sees requests. */
      existing?: ReturnType<typeof summarizeRequest> & { status: string };
      /** For not_allowed: activity, location, event or note. */
      field?: string;
      /** For not_allowed: inappropriate, private_place or not_an_activity. */
      problem?: 'inappropriate' | 'private_place' | 'not_an_activity';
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
  // The AI never runs for a restricted user; this holds even if something else calls in.
  if (isRestricted(user, now)) return { ok: false, reason: 'restricted' };
  if (!Number.isInteger(input.spots) || input.spots < 1 || input.spots > MAX_SPOTS) {
    return { ok: false, reason: 'invalid_spots' };
  }
  if (input.startsAt.getTime() < now.getTime() - PAST_TOLERANCE_MS) {
    return { ok: false, reason: 'in_the_past' };
  }
  if (input.startsAt.getTime() > now.getTime() + settings.requestMaxAheadMs) {
    return { ok: false, reason: 'too_far_ahead' };
  }
  const isOther = input.activity === 'other';
  const customActivity = isOther
    ? cleanRequestText(input.customActivity, CUSTOM_ACTIVITY_MAX_CHARS)
    : null;
  if (isOther && !customActivity) return { ok: false, reason: 'missing_custom_activity' };
  const sameThing = (r: { activity: RequestActivity; customActivity: string | null }) =>
    r.activity === input.activity &&
    (!isOther || r.customActivity?.toLowerCase() === customActivity?.toLowerCase());

  // The same request filed twice (a double text, or the AI misreading a
  // follow-up) would invite the same people twice and use up their daily limit.
  const window = settings.duplicateRequestWindowMs;
  const repeat = (
    await store.requests.listLiveByRequesterStartingBetween(
      user.id,
      new Date(input.startsAt.getTime() - window),
      new Date(input.startsAt.getTime() + window),
    )
  ).find(sameThing);
  if (repeat) {
    return {
      ok: false,
      reason: 'duplicate_request',
      existing: { ...summarizeRequest(deps, repeat), status: repeat.status },
    };
  }

  // Two people asking for the same thing should end up in one game, not two
  // half-empty ones: the later asker is offered the earlier one first.
  if (!input.fileAnyway) {
    const games = await findSimilarGames(deps, user, input.activity, input.startsAt, sameThing);
    if (games.length > 0) {
      // Kept so a "yeah" on their next text can still find these.
      await store.users.update(user.id, {
        offeredGameIds: games.map((g) => g.request_id),
        offeredGamesAt: now,
      });
      return { ok: false, reason: 'similar_game_open', games };
    }
  }

  // Checked before the content checks, which cost an AI call each.
  const filedToday = await store.requests.countCreatedByRequesterSince(
    user.id,
    new Date(now.getTime() - DAY_MS),
  );
  if (filedToday >= settings.maxRequestsPerDay) return { ok: false, reason: 'too_many_requests' };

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

  // Everything they typed goes to strangers in invites and the group intro,
  // so it is checked before anything is saved or sent.
  const location = input.location.trim().slice(0, 80);
  const event = takesEvent(input.activity)
    ? cleanRequestText(input.event, settings.requestEventMaxChars)
    : null;
  const note = cleanRequestText(input.note, settings.requestNoteMaxChars);
  const screened = await screenForOthers(
    deps,
    user,
    [
      ...(customActivity ? [{ field: 'activity', value: customActivity }] : []),
      { field: 'location', value: location },
      ...(event ? [{ field: 'event', value: event }] : []),
      ...(note ? [{ field: 'note', value: note }] : []),
    ],
    isOther ? await store.users.listOtherInterestLabels(INTEREST_LABELS_OFFERED) : [],
  );
  if (!screened.ok) {
    return screened.reason === 'not_allowed'
      ? { ok: false, reason: 'not_allowed', field: screened.field, problem: screened.problem }
      : { ok: false, reason: 'check_unavailable' };
  }

  // Other students will plan around this, so the requester must be a verified
  // student. The plan is held, already checked, and filed the moment they
  // press the button in the email (onboarding.confirmVerification).
  if (!user.emailVerifiedAt) {
    await store.users.update(user.id, {
      heldAction: {
        kind: 'request',
        activity: input.activity,
        customActivity,
        spots: input.spots,
        startsAt: input.startsAt.toISOString(),
        location,
        event,
        note,
      },
      pendingRequest: null,
      pendingRequestAt: null,
    });
    return { ok: false, reason: 'verify_first' };
  }

  const request = await store.requests.create({
    requesterId: user.id,
    activity: input.activity,
    customActivity,
    interestLabels: isOther ? screened.matchingInterests : [],
    // Someone who asked for their own gender only gets a same-gender game.
    onlyGender: requestOnlyGender(user.gender, user.genderPreference),
    spots: input.spots,
    startsAt: input.startsAt,
    location,
    event,
    note,
    expiresAt,
    createdAt: now,
  });

  // A request saved during signup has now been filed (or replaced by this
  // one), and any games they were offered instead were turned down.
  await store.users.update(user.id, {
    pendingRequest: null,
    pendingRequestAt: null,
    offeredGameIds: null,
    offeredGamesAt: null,
  });

  const candidates = await store.invites.findCandidates(
    request.id,
    new Date(now.getTime() - DAY_MS),
    now,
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
 * Other people's open games for the same activity on the same local day as
 * `startsAt`, that this user could join right now: not started, spots left,
 * not one they are already in, and allowed by the gender rule. Earliest filed
 * first, at most `similarGamesOffered`.
 */
async function findSimilarGames(
  deps: Deps,
  user: User,
  activity: RequestActivity,
  startsAt: Date,
  sameThing: (r: MeetupRequest) => boolean,
): Promise<SimilarGame[]> {
  const { store, settings } = deps;
  // A day either side covers the local day whatever the offset; the exact
  // calendar-day check is below.
  const nearby = await store.requests.listOpenForActivityStartingBetween(
    activity,
    new Date(startsAt.getTime() - DAY_MS),
    new Date(startsAt.getTime() + DAY_MS),
  );
  const games: SimilarGame[] = [];
  for (const request of nearby) {
    if (games.length >= settings.similarGamesOffered) break;
    if (!sameThing(request)) continue;
    if (!isSameLocalDay(request.startsAt, startsAt, settings.timeZone)) continue;
    const game = await joinableGame(deps, user, request);
    if (game) games.push(game);
  }
  return games;
}

/**
 * Someone else's game as offered to this user, or null if they could not join
 * it right now: their own, started, not looking, full, one they are already
 * in, kept from them by the gender rule, or organized by someone moots no
 * longer texts.
 */
async function joinableGame(
  deps: Deps,
  user: User,
  request: MeetupRequest,
): Promise<SimilarGame | null> {
  const { store } = deps;
  const now = deps.clock.now();
  if (request.requesterId === user.id || request.status !== 'open') return null;
  if (request.startsAt.getTime() <= now.getTime()) return null;
  if (!canJoinGame(request.onlyGender, user.gender, user.genderPreference)) return null;
  const invites = await store.invites.listForRequest(request.id);
  const mine = invites.find((i) => i.userId === user.id);
  if (mine?.status === 'accepted') return null;
  const spotsLeft = request.spots - invites.filter((i) => i.status === 'accepted').length;
  if (spotsLeft <= 0) return null;
  const organizer = await store.users.findById(request.requesterId);
  if (!organizer || organizer.optedOutAt || isRestricted(organizer, now)) return null;
  return {
    ...summarizeRequest(deps, request),
    organizer: organizer.firstName ?? 'someone',
    spots_left: spotsLeft,
    already_invited: mine?.status === 'sent',
  };
}

/**
 * The games this user was offered instead of filing their own, if that was
 * within `offeredGamesTtlMs` and they can still join them. Shown to the AI on
 * later turns, since the offer itself was only in a tool result.
 */
export async function offeredGames(deps: Deps, user: User): Promise<SimilarGame[]> {
  const { offeredGameIds: ids, offeredGamesAt: at } = user;
  if (!ids || !at) return [];
  if (deps.clock.now().getTime() - at.getTime() > deps.settings.offeredGamesTtlMs) return [];
  const games: SimilarGame[] = [];
  for (const id of ids) {
    const request = await deps.store.requests.findById(id);
    const game = request ? await joinableGame(deps, user, request) : null;
    if (game) games.push(game);
  }
  return games;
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
    now,
  );
  const picked = selectWave(candidates, {
    waveSize: settings.waveSize,
    maxInvitesPerDay: settings.maxInvitesPerDay,
    firstWave: wave === 1,
    seed: requestId,
  });

  if (picked.length === 0) {
    // Everyone who can be asked right now has been. The request stays open
    // until it starts: say so once, then look again later, since new people
    // sign up and daily invite limits reset.
    const requester = await store.users.findById(request.requesterId);
    // Recorded before sending, so a restart or retry can never send it twice.
    // The idempotency key alone was not enough: the provider only remembers
    // keys in memory, which a redeploy wipes.
    if (requester && (await store.requests.markEveryoneAsked(requestId, now))) {
      await sendText(
        deps,
        requester,
        copy.allAsked(
          activityPhrase(request.activity, request.event, request.customActivity),
          taken,
          whenText(deps, request),
        ),
        { kind: 'template', level: 0, requestId, idempotencyKey: `exhausted:${requestId}` },
      );
    }
    const retryAt = new Date(now.getTime() + settings.waveRetryWhenExhaustedMs);
    if (retryAt.getTime() < request.expiresAt.getTime()) {
      await enqueueForRequest(deps, JOB_KINDS.wave, { requestId, wave }, retryAt);
    }
    return;
  }

  const requester = await store.users.findById(request.requesterId);
  const details = {
    requesterFirstName: requester?.firstName ?? 'someone',
    what: activityPhrase(request.activity, request.event, request.customActivity),
    spots: request.spots,
    when: whenText(deps, request),
    location: request.location,
    note: request.note,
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
    // "It's not on your list" reads oddly to someone who has no list yet.
    const tryIt = !candidate.matchesInterest && (await hasAnyInterest(deps, invitee.id));
    const text = tryIt ? copy.inviteToTry(details) : copy.invite(details);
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
  /** creating: they are the first yes and the chat is being made. adding: they join an existing chat. */
  | { ok: true; outcome: 'accepted'; groupChat: 'creating' | 'adding' }
  | { ok: true; outcome: 'declined' }
  /** verify_first: their UT email is not verified; the yes is held until it is. */
  | { ok: false; reason: 'no_invite' | 'full' | 'closed' | 'verify_first' };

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

  // Saying yes puts them in a group chat with phone numbers visible, so only a
  // verified student can. The yes is held without taking a spot, and carried
  // out the moment they verify (onboarding.confirmVerification).
  if (!user.emailVerifiedAt) {
    if (invite.status !== 'sent') return { ok: false, reason: 'closed' };
    await store.users.update(user.id, { heldAction: { kind: 'accept', requestId } });
    return { ok: false, reason: 'verify_first' };
  }

  // They were asked whether they would try this and said yes, so it is one of
  // their interests now, whether or not a spot is still free.
  if (!invite.matchedInterest) await addInterest(deps, user, requestId);

  const result = await store.invites.accept(requestId, user.id, now);
  if (result.outcome !== 'accepted') return { ok: false, reason: result.outcome };

  const request = await store.requests.findById(requestId);
  // The last spot is taken: stop looking now rather than at the start time.
  if (result.filled && request) await closeRequest(deps, request, 'filled');

  // The chat is created or grown by a separate job, so a messaging failure is
  // retried on its own without re-running this conversation.
  await enqueueForRequest(deps, JOB_KINDS.group, { requestId }, now);
  return {
    ok: true,
    outcome: 'accepted',
    groupChat: request?.groupChatId ? 'adding' : 'creating',
  };
}

export type JoinGameResult =
  | { ok: true; outcome: 'accepted'; groupChat: 'creating' | 'adding' }
  | {
      ok: false;
      reason:
        | 'onboarding_incomplete'
        | 'restricted'
        | 'not_found'
        /** It is their own game. */
        | 'own_game'
        | 'already_started'
        | 'full'
        | 'closed'
        /** The game is limited in a way that leaves them out. Say it is not available. */
        | 'not_eligible'
        /** Their UT email is not verified; the join is held and carried out when it is. */
        | 'verify_first';
    };

/**
 * Puts someone into another person's open game, for when they asked for the
 * same thing and chose to join instead of filing their own. It goes through
 * the same spot-taking as a yes to an invite, so a spot is given only if one
 * is left, and the group chat is created or grown the same way. The row it
 * records is marked self-joined: it was not an invite and does not count
 * toward their daily invite limit.
 */
export async function joinGame(deps: Deps, user: User, requestId: string): Promise<JoinGameResult> {
  const { store } = deps;
  const now = deps.clock.now();
  if (user.onboardingStep !== 'active') return { ok: false, reason: 'onboarding_incomplete' };
  if (isRestricted(user, now)) return { ok: false, reason: 'restricted' };

  const request = await store.requests.findById(requestId);
  if (!request) return { ok: false, reason: 'not_found' };
  if (request.requesterId === user.id) return { ok: false, reason: 'own_game' };
  if (request.startsAt.getTime() <= now.getTime()) return { ok: false, reason: 'already_started' };
  if (request.status === 'filled') return { ok: false, reason: 'full' };
  if (request.status !== 'open') return { ok: false, reason: 'closed' };
  // The same rule as who is invited, so nobody who asked for their own gender
  // lands in a mixed game and nobody else lands in a same-gender one.
  if (!canJoinGame(request.onlyGender, user.gender, user.genderPreference)) {
    return { ok: false, reason: 'not_eligible' };
  }

  // A group chat shares phone numbers, so only a verified student joins. The
  // join is held and carried out when they press the button in the email.
  if (!user.emailVerifiedAt) {
    await store.users.update(user.id, { heldAction: { kind: 'join', requestId } });
    return { ok: false, reason: 'verify_first' };
  }

  // An invite they already hold to this game is simply answered yes.
  const existing = await store.invites.find(requestId, user.id);
  if (!existing) {
    await store.invites.createMany(
      requestId,
      [{ userId: user.id, matchedInterest: true, selfJoined: true }],
      0,
      now,
    );
  }
  const result = await respondToInvite(deps, user, requestId, true);
  if (result.ok && result.outcome === 'accepted') {
    await store.users.update(user.id, { offeredGameIds: null, offeredGamesAt: null });
    return result;
  }
  const reason = result.ok ? 'closed' : result.reason === 'full' ? 'full' : 'closed';
  // The row was only a way in; left as unanswered it would read as an invite.
  if (!existing) await store.invites.setStatus(requestId, user.id, 'missed', now);
  return { ok: false, reason };
}

/**
 * Closes an open request once: stops further answers and schedules the
 * check-in when a group exists or is on its way. Returns false if it was
 * already closed.
 */
async function closeRequest(
  deps: Deps,
  request: MeetupRequest,
  status: 'filled' | 'partial' | 'unfilled',
): Promise<boolean> {
  const { store, settings } = deps;
  const closed = await store.requests.close(request.id, status, deps.clock.now());
  if (!closed) return false;
  await store.invites.markUnansweredMissed(request.id);
  if (status !== 'unfilled') {
    await enqueueForRequest(
      deps,
      JOB_KINDS.checkin,
      { requestId: request.id },
      new Date(request.startsAt.getTime() + settings.checkinAfterStartMs),
    );
  }
  return true;
}

/** True if the user has picked at least one category or other interest. */
async function hasAnyInterest(deps: Deps, userId: string): Promise<boolean> {
  const { categories, other } = await deps.store.users.getInterests(userId);
  return categories.length > 0 || other.length > 0;
}

/** Adds a request's category (or off-list label) to a user's interests, keeping the rest. */
async function addInterest(deps: Deps, user: User, requestId: string): Promise<void> {
  const request = await deps.store.requests.findById(requestId);
  if (!request) return;
  const interests = await deps.store.users.getInterests(user.id);
  if (request.activity === 'other') {
    // An off-list activity is kept as a typed interest, so the next request
    // for something like it finds them first.
    const label = request.customActivity;
    if (!label || interests.other.includes(label)) return;
    await deps.store.users.setInterests(user.id, {
      ...interests,
      other: [...interests.other, label],
    });
    return;
  }
  const category = categoryOf(request.activity);
  if (interests.categories.includes(category)) return;
  await deps.store.users.setInterests(user.id, {
    ...interests,
    categories: [...interests.categories, category],
  });
}

/**
 * Closes a request that reached its start time without filling. Run by the
 * `settle` job. With at least one yes it closes as partial, and the group
 * chat that already exists is the meetup; with none, the requester is told.
 */
export async function settleRequest(deps: Deps, requestId: string): Promise<void> {
  const { store } = deps;
  const request = await store.requests.findById(requestId);
  if (!request || request.status !== 'open') return;

  const accepted = (await store.invites.listForRequest(requestId)).filter(
    (i) => i.status === 'accepted',
  );
  const status =
    accepted.length >= request.spots ? 'filled' : accepted.length > 0 ? 'partial' : 'unfilled';
  if (!(await closeRequest(deps, request, status)) || status !== 'unfilled') return;

  const requester = await store.users.findById(request.requesterId);
  if (!requester) return;
  await sendText(
    deps,
    requester,
    copy.unfilled(
      activityPhrase(request.activity, request.event, request.customActivity),
      whenText(deps, request),
    ),
    { kind: 'template', level: 0, requestId, idempotencyKey: `unfilled:${requestId}` },
  );
}

/**
 * Brings a request's group chat up to date with everyone who has said yes.
 * Run by the `group` job after each yes.
 *
 * The first run creates the chat with the requester and everyone in so far.
 * Later runs add each new person and post one line about them. Safe to run
 * again: each person is marked once they are in, so nobody is added twice.
 */
export async function syncGroup(deps: Deps, requestId: string): Promise<void> {
  const { store } = deps;
  const request = await store.requests.findById(requestId);
  // A called-off request takes nobody new.
  if (!request || request.status === 'cancelled') return;
  const requester = await store.users.findById(request.requesterId);
  if (!requester) return;

  const accepted = (await store.invites.listForRequest(requestId))
    .filter((i) => i.status === 'accepted')
    .sort((a, b) => (a.respondedAt?.getTime() ?? 0) - (b.respondedAt?.getTime() ?? 0));
  if (accepted.length === 0) return;

  const what = activityPhrase(request.activity, request.event, request.customActivity);
  const when = whenText(deps, request);
  const line = request.groupLinePhone ?? requester.linePhone;
  const userOf = async (id: string) => store.users.findById(id);

  if (!request.groupChatId) {
    // Someone who texted STOP after saying yes is left out: joining shares
    // their number, and they asked not to hear from moots.
    const joiners = (await Promise.all(accepted.map((i) => userOf(i.userId)))).filter(
      (u): u is User => u !== null && !u.optedOutAt,
    );
    if (joiners.length === 0) return;
    const members = [requester, ...joiners];
    const chatId = await deps.messaging.createGroupChat(
      members.map((m) => m.phone),
      copy.groupIntro(
        members.map((m) => m.firstName ?? 'someone'),
        what,
        when,
        request.location,
        { firstName: requester.firstName ?? 'someone', note: request.note },
      ),
      `group:${requestId}`,
      // The requester's line: they started this, so the chat comes from the number they know.
      requester.linePhone,
    );
    await store.requests.setGroupChat(requestId, chatId, requester.linePhone);
    for (const joiner of joiners)
      await store.invites.markAddedToGroup(requestId, joiner.id, deps.clock.now());
    return;
  }

  const inChat = new Set([
    requester.phone,
    ...(
      await Promise.all(
        accepted.filter((i) => i.addedToGroupAt).map(async (i) => (await userOf(i.userId))?.phone),
      )
    ).filter((p): p is string => p !== undefined),
  ]);
  let added = accepted.filter((i) => i.addedToGroupAt).length;

  for (const invite of accepted.filter((i) => !i.addedToGroupAt)) {
    const joiner = await userOf(invite.userId);
    if (!joiner || joiner.optedOutAt) continue;
    await deps.messaging.addToGroupChat(request.groupChatId, joiner.phone, line);
    await store.invites.markAddedToGroup(requestId, joiner.id, deps.clock.now());
    inChat.add(joiner.phone);
    added += 1;
    await deps.messaging.sendToGroupChat(
      request.groupChatId,
      copy.joined(
        joiner.firstName ?? 'someone',
        what,
        request.location,
        when,
        request.spots - added,
      ),
      `joined:${requestId}:${joiner.id}`,
      [...inChat],
      line,
    );
  }
}

/**
 * What happens to someone's games when they opt out. Called from `optOut`.
 *
 * Games they organized and that have not started are called off, exactly as
 * if they had cancelled: moots can no longer text them, so it should not keep
 * inviting people on their behalf. Anyone who said yes is told.
 *
 * In games they joined, only spots they had not yet taken up in the group chat
 * are freed: someone already in the chat may still come, since STOP means
 * "stop texting me", not "I'm out". A request that had filled reopens and
 * invites resume; one that has started is left alone.
 */
export async function releaseSpotsOnOptOut(deps: Deps, user: User): Promise<void> {
  const { store } = deps;
  const now = deps.clock.now();

  for (const request of await store.requests.listUpcomingByRequester(user.id, now)) {
    await cancelRequest(deps, user, request.id);
  }

  for (const { invite, request } of await store.invites.listAcceptedForUser(user.id)) {
    if (invite.addedToGroupAt) continue;
    if (request.startsAt.getTime() <= now.getTime()) continue;
    if (request.status !== 'open' && request.status !== 'filled') continue;

    await store.invites.setStatus(request.id, user.id, 'declined', now);
    await reopenIfFull(deps, request);
  }
}

/**
 * After someone gives up their spot, a game that had filled goes back to
 * looking: people closed out by the fill can answer again, the check-in waits
 * for the next close, and invites resume. The close at the start time was
 * scheduled when the request was made and still stands. Returns true if it
 * reopened.
 */
async function reopenIfFull(deps: Deps, request: MeetupRequest): Promise<boolean> {
  const { store } = deps;
  const now = deps.clock.now();
  if (request.status !== 'filled' || !(await store.requests.reopen(request.id))) return false;
  await store.invites.reopenMissed(request.id);
  await store.jobs.cancel(JOB_KINDS.checkin, requestLock(request.id), now);
  const nextWave =
    Math.max(...(await store.invites.listForRequest(request.id)).map((i) => i.wave)) + 1;
  await enqueueForRequest(deps, JOB_KINDS.wave, { requestId: request.id, wave: nextWave }, now);
  return true;
}

export type LeaveGameResult =
  | { ok: true }
  | {
      ok: false;
      /**
       * not_in_game: they never said yes to it, or already left. organizer: it
       * is their own game, which they cancel instead. already_started: too late.
       */
      reason: 'not_in_game' | 'organizer' | 'already_started';
    };

/**
 * Takes someone out of a game they said yes to: out of the group chat, with
 * one line there so the others know, and their spot goes back to the game,
 * reopening it if it had filled. Allowed until the game starts.
 */
export async function leaveGame(
  deps: Deps,
  user: User,
  requestId: string,
): Promise<LeaveGameResult> {
  const { store } = deps;
  const now = deps.clock.now();
  const request = await store.requests.findById(requestId);
  if (!request) return { ok: false, reason: 'not_in_game' };
  if (request.requesterId === user.id) return { ok: false, reason: 'organizer' };
  const invite = await store.invites.find(requestId, user.id);
  if (!invite || invite.status !== 'accepted') return { ok: false, reason: 'not_in_game' };
  if (request.startsAt.getTime() <= now.getTime()) return { ok: false, reason: 'already_started' };
  if (request.status !== 'open' && request.status !== 'filled') {
    return { ok: false, reason: 'not_in_game' };
  }

  await store.invites.setStatus(requestId, user.id, 'declined', now);

  const requester = await store.users.findById(request.requesterId);
  const line = request.groupLinePhone ?? requester?.linePhone ?? null;
  if (request.groupChatId && invite.addedToGroupAt) {
    try {
      await deps.messaging.removeFromGroupChat(request.groupChatId, user.phone, line);
    } catch (error) {
      // They are out of the game either way; the line below still tells the group.
      deps.log.warn(
        { requestId, err: String(error) },
        'could not remove someone from a group chat',
      );
    }
  }

  await reopenIfFull(deps, request);

  if (request.groupChatId && requester) {
    const stillIn = (await store.invites.listForRequest(requestId)).filter(
      (i) => i.status === 'accepted',
    );
    const inChat = (
      await Promise.all(
        stillIn
          .filter((i) => i.addedToGroupAt)
          .map(async (i) => (await store.users.findById(i.userId))?.phone),
      )
    ).filter((p): p is string => p !== undefined);
    await deps.messaging.sendToGroupChat(
      request.groupChatId,
      copy.leftGame(user.firstName ?? 'someone', request.spots - stillIn.length),
      `left:${requestId}:${user.id}`,
      [requester.phone, ...inChat],
      line,
    );
  }
  return { ok: true };
}

export interface RequestChanges {
  startsAt?: Date;
  location?: string;
  event?: string | null;
  note?: string | null;
  spots?: number;
}

export type UpdateRequestResult =
  | {
      ok: true;
      /** Which parts changed. */
      changed: ('time' | 'location' | 'event' | 'note' | 'people_needed')[];
      /** looking if spots are open, full if not. */
      status: 'looking' | 'full';
      /** Set when it is quiet hours: the people involved are told at this time. */
      noticeHeldUntil: string | null;
    }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'not_yours'
        | 'already_started'
        | 'already_closed'
        | 'nothing_to_change'
        | 'in_the_past'
        | 'too_far_ahead'
        | 'invalid_spots'
        /** people_needed below how many already said yes. See `peopleIn`. */
        | 'fewer_than_already_in'
        | 'not_allowed'
        | 'check_unavailable';
      peopleIn?: number;
      field?: string;
      problem?: 'inappropriate' | 'private_place' | 'not_an_activity';
    };

/**
 * Changes the time, place, game name, note or size of a request the user
 * organized, keeping it the same request, so nobody is invited twice or loses
 * an invite from their daily limit. Everyone involved is told the new plan by
 * the `update_notice` job (held overnight like invites). Changing the activity
 * itself is a different game: cancel and file a new one.
 */
export async function updateRequest(
  deps: Deps,
  user: User,
  requestId: string,
  changes: RequestChanges,
): Promise<UpdateRequestResult> {
  const { store, settings } = deps;
  const now = deps.clock.now();
  const request = await store.requests.findById(requestId);
  if (!request) return { ok: false, reason: 'not_found' };
  if (request.requesterId !== user.id) return { ok: false, reason: 'not_yours' };
  if (request.startsAt.getTime() <= now.getTime()) return { ok: false, reason: 'already_started' };
  if (request.status !== 'open' && request.status !== 'filled') {
    return { ok: false, reason: 'already_closed' };
  }

  // Work out what actually differs, after the same cleaning as a new request.
  const patch: Parameters<typeof store.requests.update>[1] = {};
  const changed: Extract<UpdateRequestResult, { ok: true }>['changed'] = [];
  if (changes.startsAt && changes.startsAt.getTime() !== request.startsAt.getTime()) {
    if (changes.startsAt.getTime() < now.getTime() - PAST_TOLERANCE_MS) {
      return { ok: false, reason: 'in_the_past' };
    }
    if (changes.startsAt.getTime() > now.getTime() + settings.requestMaxAheadMs) {
      return { ok: false, reason: 'too_far_ahead' };
    }
    patch.startsAt = changes.startsAt;
    changed.push('time');
  }
  if (changes.location !== undefined) {
    const location = changes.location.trim().slice(0, 80);
    if (location && location !== request.location) {
      patch.location = location;
      changed.push('location');
    }
  }
  if (changes.event !== undefined && takesEvent(request.activity)) {
    const event = cleanRequestText(changes.event, settings.requestEventMaxChars);
    if (event !== request.event) {
      patch.event = event;
      changed.push('event');
    }
  }
  if (changes.note !== undefined) {
    const note = cleanRequestText(changes.note, settings.requestNoteMaxChars);
    if (note !== request.note) {
      patch.note = note;
      changed.push('note');
    }
  }
  const peopleIn = (await store.invites.listForRequest(requestId)).filter(
    (i) => i.status === 'accepted',
  ).length;
  if (changes.spots !== undefined && changes.spots !== request.spots) {
    if (!Number.isInteger(changes.spots) || changes.spots < 1 || changes.spots > MAX_SPOTS) {
      return { ok: false, reason: 'invalid_spots' };
    }
    if (changes.spots < peopleIn) return { ok: false, reason: 'fewer_than_already_in', peopleIn };
    patch.spots = changes.spots;
    changed.push('people_needed');
  }
  if (changed.length === 0) return { ok: false, reason: 'nothing_to_change' };

  // New text goes to strangers, so it is checked like a new request's.
  const fields = [
    ...(patch.location ? [{ field: 'location', value: patch.location }] : []),
    ...(patch.event ? [{ field: 'event', value: patch.event }] : []),
    ...(patch.note ? [{ field: 'note', value: patch.note }] : []),
  ];
  if (fields.length > 0) {
    const screened = await screenForOthers(deps, user, fields);
    if (!screened.ok) {
      return screened.reason === 'not_allowed'
        ? { ok: false, reason: 'not_allowed', field: screened.field, problem: screened.problem }
        : { ok: false, reason: 'check_unavailable' };
    }
  }

  // The close at the start time and the check-in follow a new start time.
  if (patch.startsAt) {
    patch.expiresAt = requestExpiry(patch.startsAt, now, {
      closeBeforeStartMs: settings.requestCloseBeforeStartMs,
      minOpenMs: settings.requestMinOpenMs,
    });
  }
  let updated = await store.requests.update(requestId, { ...patch, updatedAt: now });
  if (patch.expiresAt) {
    await store.jobs.cancel(JOB_KINDS.settle, requestLock(requestId), now);
    await enqueueForRequest(deps, JOB_KINDS.settle, { requestId }, patch.expiresAt);
    if (updated.status === 'filled') {
      await store.jobs.cancel(JOB_KINDS.checkin, requestLock(requestId), now);
      await enqueueForRequest(
        deps,
        JOB_KINDS.checkin,
        { requestId },
        new Date(updated.startsAt.getTime() + settings.checkinAfterStartMs),
      );
    }
  }

  // A bigger game reopens if it was full; a smaller one may now be full.
  if (patch.spots !== undefined) {
    if (updated.status === 'filled' && patch.spots > peopleIn) await reopenIfFull(deps, updated);
    if (updated.status === 'open' && patch.spots === peopleIn) {
      await closeRequest(deps, updated, 'filled');
    }
    updated = (await store.requests.findById(requestId)) ?? updated;
  }

  // Everyone involved hears the new plan, but not overnight.
  const quiet = quietHours(deps);
  const noticeAt = deferPastQuietHours(now, quiet);
  await enqueueForRequest(
    deps,
    JOB_KINDS.updateNotice,
    { requestId, updatedAt: now.toISOString() },
    noticeAt,
  );
  return {
    ok: true,
    changed,
    status: updated.status === 'filled' ? 'full' : 'looking',
    noticeHeldUntil: isQuietTime(now, quiet)
      ? describeWhen(noticeAt, now, settings.timeZone)
      : null,
  };
}

/**
 * Tells the people involved that the organizer changed the plan: one line in
 * the group chat, and a correction to anyone whose invite is unanswered, so a
 * yes is for the right plan. Run by the `update_notice` job. Only the latest
 * edit sends, so a burst of edits becomes one notice.
 */
export async function sendUpdateNotice(
  deps: Deps,
  requestId: string,
  updatedAt: string,
): Promise<void> {
  const { store } = deps;
  const request = await store.requests.findById(requestId);
  if (!request || request.updatedAt?.toISOString() !== updatedAt) return;
  if (request.status !== 'open' && request.status !== 'filled') return;
  const requester = await store.users.findById(request.requesterId);
  if (!requester) return;

  const name = requester.firstName ?? 'someone';
  const what = activityPhrase(request.activity, request.event, request.customActivity);
  const when = whenText(deps, request);
  const invites = await store.invites.listForRequest(requestId);
  const line = request.groupLinePhone ?? requester.linePhone;

  const inChat = invites.filter((i) => i.status === 'accepted' && i.addedToGroupAt);
  if (request.groupChatId) {
    const phones = (
      await Promise.all(inChat.map(async (i) => (await store.users.findById(i.userId))?.phone))
    ).filter((p): p is string => p !== undefined);
    await deps.messaging.sendToGroupChat(
      request.groupChatId,
      copy.updatedPlan(name, what, request.location, when, request.note),
      `update:${requestId}:${updatedAt}`,
      [requester.phone, ...phones],
      line,
    );
  }

  // Anyone not in the chat yet: unanswered invites get a corrected invite;
  // a yes not yet added (the group job is about to run) gets the plan.
  for (const invite of invites) {
    const unanswered = invite.status === 'sent';
    const notYetInChat = invite.status === 'accepted' && !invite.addedToGroupAt;
    if (!unanswered && !notYetInChat) continue;
    const person = await store.users.findById(invite.userId);
    if (!person) continue;
    await sendText(
      deps,
      person,
      unanswered
        ? copy.updatedInvite(name, what, request.location, when, request.note)
        : copy.updatedPlan(name, what, request.location, when, request.note),
      {
        kind: 'template',
        level: 0,
        requestId,
        idempotencyKey: `update:${requestId}:${updatedAt}:${person.id}`,
      },
    );
  }
}

export type CancelRequestResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'not_yours' | 'already_closed' | 'already_started' };

/**
 * Calls off a request, whether it is still looking or already full, until it
 * starts. People who had said yes are told: in the group chat once there is
 * one, otherwise one to one. The check-in is cancelled.
 */
export async function cancelRequest(
  deps: Deps,
  user: User,
  requestId: string,
): Promise<CancelRequestResult> {
  const { store } = deps;
  const request = await store.requests.findById(requestId);
  if (!request) return { ok: false, reason: 'not_found' };
  if (request.requesterId !== user.id) return { ok: false, reason: 'not_yours' };
  const now = deps.clock.now();
  if (request.startsAt.getTime() <= now.getTime()) return { ok: false, reason: 'already_started' };

  const closed = await store.requests.cancel(requestId, now);
  if (!closed) return { ok: false, reason: 'already_closed' };
  // A game that had filled already has its "did it happen?" scheduled.
  await store.jobs.cancel(JOB_KINDS.checkin, requestLock(requestId), now);

  const invites = await store.invites.listForRequest(requestId);
  await store.invites.markUnansweredMissed(requestId);
  const text = copy.cancelled(
    user.firstName ?? 'someone',
    activityPhrase(request.activity, request.event, request.customActivity),
    whenText(deps, request),
  );

  // Once there is a group chat, one message there tells everyone at once.
  if (request.groupChatId) {
    const inChat = (
      await Promise.all(
        invites
          .filter((i) => i.status === 'accepted' && i.addedToGroupAt)
          .map(async (i) => (await store.users.findById(i.userId))?.phone),
      )
    ).filter((p): p is string => p !== undefined);
    await deps.messaging.sendToGroupChat(
      request.groupChatId,
      text,
      `cancelled:${requestId}`,
      // An organizer who opted out is not texted, even through a simulated group.
      [...(user.optedOutAt ? [] : [user.phone]), ...inChat],
      request.groupLinePhone ?? user.linePhone,
    );
    return { ok: true };
  }

  for (const invite of invites.filter((i) => i.status === 'accepted')) {
    const invitee = await store.users.findById(invite.userId);
    if (!invitee) continue;
    await sendText(deps, invitee, text, {
      kind: 'template',
      level: 0,
      requestId,
      idempotencyKey: `cancelled:${requestId}:${invitee.id}`,
    });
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
    await sendText(
      deps,
      member,
      copy.checkin(
        activityPhrase(request.activity, request.event, request.customActivity),
        request.location,
      ),
      {
        kind: 'template',
        level: 1,
        requestId,
        idempotencyKey: `checkin:${requestId}:${id}`,
      },
    );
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
    activity_casual: activityPhrase(request.activity, request.event, request.customActivity),
    custom_activity: request.customActivity,
    event: request.event,
    people_needed: request.spots,
    when: whenText(deps, request),
    location: request.location,
    // The requester's note, as invitees see it ("texas vs ou").
    note: request.note,
  };
}
