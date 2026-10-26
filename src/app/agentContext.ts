/**
 * Builds what the AI is told about a user at the start of each turn.
 *
 * The AI has no memory between turns. Everything it knows about who it is
 * talking to comes from this snapshot plus the recent messages, both read
 * fresh from the database, so it can never act on stale state.
 */
import { activityPhrase } from '../domain/activities.js';
import { describeWhen } from '../domain/time.js';
import type { HeldAction, RequestStatus, User } from '../domain/types.js';
import type { AgentTurn, AgentTrigger, TranscriptLine } from '../ports/services.js';
import type { Deps } from './deps.js';
import { freshPendingRequest } from './onboarding.js';
import { offeredGames, summarizeRequest } from './requests.js';

/** A held action as the AI reads it: the plan they filed, or the game they said yes to. */
function describeHeld(deps: Deps, held: HeldAction | null): Record<string, unknown> | null {
  if (!held) return null;
  if (held.kind === 'accept') return { kind: 'yes_to_invite', request_id: held.requestId };
  if (held.kind === 'join') return { kind: 'joining_game', request_id: held.requestId };
  return {
    kind: 'request',
    activity_casual: activityPhrase(held.activity, held.event, held.customActivity),
    people_needed: held.spots,
    when: describeWhen(new Date(held.startsAt), deps.clock.now(), deps.settings.timeZone),
    location: held.location,
    note: held.note,
  };
}

/** The user's profile and everything currently in flight for them. */
export async function buildState(deps: Deps, user: User): Promise<Record<string, unknown>> {
  const { store } = deps;
  const since = new Date(deps.clock.now().getTime() - deps.settings.closedInviteLookbackMs);
  const now = deps.clock.now();
  const [
    interests,
    pendingVerification,
    organizing,
    accepted,
    openInvites,
    closedInvites,
    pendingCheckins,
  ] = await Promise.all([
    store.users.getInterests(user.id),
    store.verifications.latestPendingForUser(user.id),
    store.requests.listUpcomingByRequester(user.id, now),
    store.invites.listAcceptedForUser(user.id),
    store.invites.listOpenForUser(user.id),
    store.invites.listRecentlyClosedForUser(user.id, since),
    store.checkins.listPendingForUser(user.id),
  ]);

  // Every upcoming game they are in, whether they organized it or said yes to
  // it, and whether it is still looking or already full. Without this, a game
  // vanished from view the moment it filled, and nobody could cancel, drop
  // out, or ask "what time again?".
  const playing = accepted
    .map((a) => a.request)
    .filter(
      (r) => r.startsAt.getTime() > now.getTime() && (r.status === 'open' || r.status === 'filled'),
    );
  const games = await Promise.all(
    [
      ...organizing.map((r) => ({ r, role: 'organizer' as const })),
      ...playing.map((r) => ({ r, role: 'player' as const })),
    ]
      .sort((a, b) => a.r.startsAt.getTime() - b.r.startsAt.getTime())
      .map(async ({ r, role }) => {
        const invites = await store.invites.listForRequest(r.id);
        const yes = invites.filter((i) => i.status === 'accepted');
        const nameOf = async (id: string) =>
          (await store.users.findById(id))?.firstName ?? 'someone';
        return {
          ...summarizeRequest(deps, r),
          role,
          // First names only, as in invites. Everyone in it sees them in the group chat anyway.
          organizer: role === 'organizer' ? 'you' : await nameOf(r.requesterId),
          who_is_in: await Promise.all(yes.map((i) => nameOf(i.userId))),
          spots_left: Math.max(0, r.spots - yes.length),
          still_looking: r.status === 'open',
          group_chat_started: r.groupChatId !== null,
          ...(role === 'organizer' ? { people_asked: invites.length } : {}),
        };
      }),
  );

  const checkins = (
    await Promise.all(
      pendingCheckins.map(async (c) => {
        const request = await store.requests.findById(c.requestId);
        return request ? summarizeRequest(deps, request) : null;
      }),
    )
  ).filter((c) => c !== null);

  return {
    profile: {
      first_name: user.firstName,
      onboarding_step: user.onboardingStep,
      email_verified: user.emailVerifiedAt !== null,
      // Shown only while unverified, so the agent can say where the link went.
      email_awaiting_verification: user.emailVerifiedAt
        ? null
        : (pendingVerification?.email ?? null),
      // Theirs only, never to be mentioned to anyone else. Null: not asked yet.
      gender: user.gender,
      // same: only their own gender is invited to their games, and they only
      // get same-gender invites. any: mixed.
      gender_preference: user.genderPreference,
      // Broad categories they picked: sports, hanging_out, studying, other.
      interests: interests.categories,
      other_interests: interests.other,
      skill_level: user.skillLevel,
      home_area: user.homeArea,
      availability: user.availability,
      // Something they asked for before signup finished, to pick up once they are set up.
      request_from_signup: freshPendingRequest(deps, user),
      // What code will do the moment they verify their email.
      held_until_verified: describeHeld(deps, user.heldAction),
    },
    my_games: games,
    open_invites: openInvites.map(({ invite, request, requesterFirstName }) => ({
      ...summarizeRequest(deps, request),
      from: requesterFirstName,
      // False: they never listed this activity and were asked whether they would try it.
      on_their_list: invite.matchedInterest,
    })),
    // Someone else's plan that ended before this person answered. Lets a late
    // "yeah" get a plain "that one filled up" instead of confusion.
    closed_invites: closedInvites.map(({ request, requesterFirstName }) => ({
      ...summarizeRequest(deps, request),
      from: requesterFirstName,
      ended: endedAs(request.status),
    })),
    pending_checkins: checkins,
    // Someone else's games they were just offered instead of filing their own
    // (create_request said similar_game_open). A "yeah" means join_game.
    games_offered: await offeredGames(deps, user),
  };
}

/** How a closed request ended, in the words the AI is told. */
function endedAs(status: RequestStatus): 'filled' | 'started' | 'called_off' {
  if (status === 'filled') return 'filled';
  if (status === 'cancelled') return 'called_off';
  // Partial and unfilled requests close at their start time.
  return 'started';
}

/** Assembles a full turn: state, recent conversation and the reason for running. */
export async function buildTurn(deps: Deps, user: User, trigger: AgentTrigger): Promise<AgentTurn> {
  const recent = await deps.store.messages.recent(user.id, deps.settings.agentHistoryLimit);
  const transcript: TranscriptLine[] = recent.map((m) => ({
    from: m.direction === 'inbound' ? 'user' : 'moots',
    body: m.body,
    at: m.createdAt,
  }));
  return {
    now: deps.clock.now(),
    state: await buildState(deps, user),
    transcript,
    trigger,
  };
}
