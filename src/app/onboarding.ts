/**
 * Getting a user started: name, interests, and UT email verification.
 *
 * The flow is name -> gender and who they want to meet (one poll) ->
 * interests (a poll) -> one usage example -> quiet. Email is not
 * part of signup: it is asked for the first time someone files a request or
 * says yes to an invite, because that is when another student relies on them
 * being a student. What they tried is held (`users.held_action`) and carried
 * out when they press the button in the email. The AI runs the conversation;
 * these functions hold the rules and are the only things that change a
 * user's onboarding step.
 *
 * Each returns a small result object rather than throwing for expected
 * outcomes (a non-UT address, a link that expired), because the AI reads the
 * result and explains it to the user in its own words.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { InterestCategory } from '../domain/activities.js';
import { effectivePreference, type Gender, type GenderPreference } from '../domain/gender.js';
import type { HeldAction, User } from '../domain/types.js';
import { parseUtEmail } from '../domain/utEmail.js';
import * as copy from './copy.js';
import type { Deps } from './deps.js';
import { screenForOthers } from './moderation.js';
import { sendText } from './outbox.js';
import { activityPhrase } from '../domain/activities.js';
import {
  createRequest,
  joinGame,
  releaseSpotsOnOptOut,
  respondToInvite,
  whenText,
} from './requests.js';

/** Only the hash of a link token is ever stored. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Keeps the first word of whatever was given and tidies it into a first name. */
function cleanFirstName(raw: string): string | null {
  const word = raw.trim().split(/\s+/)[0] ?? '';
  const letters = word.replace(/[^\p{L}'-]/gu, '').slice(0, 30);
  if (letters.length === 0) return null;
  return letters.charAt(0).toUpperCase() + letters.slice(1);
}

export type SetNameResult =
  | { ok: true; firstName: string }
  /**
   * invalid_name: no usable name in what they wrote. not_allowed: it cannot be
   * shown to other students. check_unavailable: the content check could not
   * run; nothing was saved and they can try again shortly.
   */
  | { ok: false; reason: 'invalid_name' | NameProblem };

/**
 * not_allowed: it cannot be shown to other students. check_unavailable: the
 * content check could not run. name_change_too_soon: they changed it within
 * the last week. Nothing is saved in any of these cases.
 */
type NameProblem = 'not_allowed' | 'check_unavailable' | 'name_change_too_soon';

/**
 * Checks a first name before it is saved: it appears in every invite this
 * person sends, so other students will read it.
 */
async function screenName(
  deps: Deps,
  user: User,
  rawName: string,
): Promise<null | 'not_allowed' | 'check_unavailable'> {
  // The name as typed, not as tidied: tidying drops digits and symbols, which
  // would turn a dodge like "f4ggot" into something the word check misses.
  const asTyped = rawName.trim().slice(0, 60);
  const screened = await screenForOthers(deps, user, [{ field: 'first_name', value: asTyped }]);
  return screened.ok ? null : screened.reason;
}

/**
 * Checks a new name and works out what to save with it. Once signed up, a
 * name can change once a week; during signup it is free, since nobody sees it
 * yet and typos get fixed. The same name again is not a change.
 */
async function checkNewName(
  deps: Deps,
  user: User,
  rawName: string,
  firstName: string,
): Promise<{ ok: true; changedAt: Date | null } | { ok: false; reason: NameProblem }> {
  const now = deps.clock.now();
  const signedUp = user.onboardingStep === 'active';
  const isChange = user.firstName?.toLowerCase() !== firstName.toLowerCase();
  if (signedUp && isChange && user.nameChangedAt) {
    const since = now.getTime() - user.nameChangedAt.getTime();
    if (since < deps.settings.nameChangeCooldownMs) {
      return { ok: false, reason: 'name_change_too_soon' };
    }
  }
  const problem = await screenName(deps, user, rawName);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, changedAt: signedUp && isChange ? now : null };
}

/** Saves the user's first name. This is the moment a bare record becomes a profile. */
export async function setName(deps: Deps, user: User, rawName: string): Promise<SetNameResult> {
  const firstName = cleanFirstName(rawName);
  if (!firstName) return { ok: false, reason: 'invalid_name' };
  const checked = await checkNewName(deps, user, rawName, firstName);
  if (!checked.ok) return checked;
  await deps.store.users.update(user.id, {
    firstName,
    ...(checked.changedAt ? { nameChangedAt: checked.changedAt } : {}),
    ...(user.onboardingStep === 'awaiting_name' ? { onboardingStep: 'awaiting_gender' } : {}),
  });
  return { ok: true, firstName };
}

export type SubmitEmailResult =
  | { ok: true; email: string }
  | {
      ok: false;
      reason: 'no_email' | 'not_ut' | 'already_verified' | 'email_taken' | 'too_many_attempts';
    };

/**
 * Checks an address against the UT rule and emails a verification link.
 * Submitting a different address replaces the previous one; older links stop working.
 */
export async function submitEmail(
  deps: Deps,
  user: User,
  rawEmail: string,
): Promise<SubmitEmailResult> {
  if (user.emailVerifiedAt) return { ok: false, reason: 'already_verified' };

  const parsed = parseUtEmail(rawEmail);
  if (!parsed.ok) return parsed;

  const holder = await deps.store.users.findByEmail(parsed.email);
  if (holder && holder.id !== user.id) return { ok: false, reason: 'email_taken' };

  const now = deps.clock.now();
  const { settings, store } = deps;
  const recent = await store.verifications.countCreatedSince(
    user.id,
    new Date(now.getTime() - 60 * 60_000),
  );
  if (recent >= settings.maxVerificationEmailsPerHour) {
    return { ok: false, reason: 'too_many_attempts' };
  }

  const token = randomBytes(32).toString('base64url');
  await store.verifications.expireAllForUser(user.id, now);
  await store.verifications.create({
    userId: user.id,
    email: parsed.email,
    tokenHash: hashToken(token),
    expiresAt: new Date(now.getTime() + settings.verificationTtlMs),
    createdAt: now,
  });
  await deps.email.sendVerification(parsed.email, `${deps.publicBaseUrl}/verify/${token}`);
  return { ok: true, email: parsed.email };
}

export type ResendResult = SubmitEmailResult | { ok: false; reason: 'nothing_to_resend' };

/** Sends a fresh link to the address the user last gave. */
export async function resendVerification(deps: Deps, user: User): Promise<ResendResult> {
  const pending = await deps.store.verifications.latestPendingForUser(user.id);
  if (!pending) return { ok: false, reason: 'nothing_to_resend' };
  return submitEmail(deps, user, pending.email);
}

export type LinkStatus = 'valid' | 'invalid' | 'expired' | 'used';

/**
 * Reports whether a link could be confirmed, without confirming it.
 *
 * Opening the link must not verify the account: university mail scanners open
 * every link in an email, so only the button press (`confirmVerification`)
 * counts. This is what the GET page uses to decide what to show.
 */
export async function checkVerificationLink(deps: Deps, token: string): Promise<LinkStatus> {
  const v = await deps.store.verifications.findByTokenHash(hashToken(token));
  if (!v) return 'invalid';
  if (v.usedAt) return 'used';
  if (v.expiresAt.getTime() <= deps.clock.now().getTime()) return 'expired';
  return 'valid';
}

export type ConfirmResult =
  | { ok: true; alreadyVerified: boolean }
  | { ok: false; reason: 'invalid' | 'expired' | 'email_taken' };

/**
 * Confirms a verification link (the button press) and, on first success,
 * carries out whatever the user was waiting to do (file a request, join a
 * game) and texts them how it went, so they never have to come back and type
 * it again.
 */
export async function confirmVerification(deps: Deps, token: string): Promise<ConfirmResult> {
  const { store } = deps;
  const v = await store.verifications.findByTokenHash(hashToken(token));
  if (!v) return { ok: false, reason: 'invalid' };
  // Pressing the button twice, or going back and pressing again, is still a success.
  if (v.usedAt) return { ok: true, alreadyVerified: true };

  const now = deps.clock.now();
  if (v.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' };

  const user = await store.users.findById(v.userId);
  if (!user) return { ok: false, reason: 'invalid' };

  // Re-checked here because someone else may have verified this address
  // between the link being sent and the button being pressed.
  const holder = await store.users.findByEmail(v.email);
  if (holder && holder.id !== user.id) return { ok: false, reason: 'email_taken' };

  await store.verifications.markUsed(v.id, now);
  const verified = await store.users.update(user.id, {
    email: v.email,
    emailVerifiedAt: now,
    heldAction: null,
  });
  const text = await carryOutHeldAction(deps, verified, user.heldAction);
  await sendText(deps, verified, text, {
    kind: 'template',
    level: 0,
    idempotencyKey: `verified:${v.id}`,
  });
  return { ok: true, alreadyVerified: false };
}

/**
 * Does what an unverified user was waiting to do, through the same use cases
 * as always, so every rule is checked again: the time may have passed or the
 * game filled while they verified. Returns the text that tells them how it went.
 */
async function carryOutHeldAction(
  deps: Deps,
  user: User,
  held: HeldAction | null,
): Promise<string> {
  if (!held) return copy.VERIFIED;
  if (held.kind === 'accept' || held.kind === 'join') {
    const result =
      held.kind === 'accept'
        ? await respondToInvite(deps, user, held.requestId, true)
        : await joinGame(deps, user, held.requestId);
    return result.ok ? copy.VERIFIED_JOINING : copy.VERIFIED_GAME_GONE;
  }
  const result = await createRequest(deps, user, {
    activity: held.activity,
    customActivity: held.customActivity,
    spots: held.spots,
    startsAt: new Date(held.startsAt),
    location: held.location,
    event: held.event,
    note: held.note,
    // They were offered any game already going before this was held.
    fileAnyway: true,
  });
  if (!result.ok) return copy.VERIFIED_REQUEST_FAILED;
  const request = await deps.store.requests.findById(result.requestId);
  if (!request || result.status === 'unfilled') return copy.VERIFIED_NOBODY_AROUND;
  return copy.verifiedAskingAround(
    activityPhrase(request.activity, request.event, request.customActivity),
    request.location,
    whenText(deps, request),
    result.invitesHeldUntil,
  );
}

export type SetGenderResult = {
  ok: true;
  gender: Gender;
  /** Null when they still need to say: male or female with no preference yet. */
  preference: GenderPreference | null;
  /** True when the next question is whether they want just their own gender. */
  askPreference: boolean;
};

/**
 * Saves someone's gender and, if given, whether they want just their own
 * gender or anyone. Other and rather-not-say are always "anyone" and are not
 * asked. During signup, male or female with no preference moves them to the
 * preference question; anything complete moves them on to interests. Never
 * shown to anyone.
 */
export async function setGender(
  deps: Deps,
  user: User,
  input: { gender: Gender; preference?: GenderPreference | null },
): Promise<SetGenderResult> {
  const binary = input.gender === 'male' || input.gender === 'female';
  const preference = binary ? (input.preference ?? null) : effectivePreference(input.gender, null);
  const inGenderSteps =
    user.onboardingStep === 'awaiting_gender' ||
    user.onboardingStep === 'awaiting_gender_preference';
  const askPreference = preference === null;
  await deps.store.users.update(user.id, {
    gender: input.gender,
    genderPreference: preference,
    ...(inGenderSteps
      ? {
          onboardingStep: askPreference
            ? ('awaiting_gender_preference' as const)
            : ('awaiting_interests' as const),
        }
      : {}),
  });
  return {
    ok: true,
    gender: input.gender,
    preference,
    askPreference: askPreference && inGenderSteps,
  };
}

export type SetInterestsResult =
  { ok: true; onboardingJustCompleted: boolean } | { ok: false; reason: 'nothing_given' };

/**
 * Replaces the user's interests: broad categories, plus anything typed that
 * fits none (kept as an "other" label). Completing this for the first time
 * ends onboarding.
 */
export async function setInterests(
  deps: Deps,
  user: User,
  interests: { categories: InterestCategory[]; other: string[] },
): Promise<SetInterestsResult> {
  const other = interests.other.map((o) => o.trim().toLowerCase().slice(0, 60)).filter(Boolean);
  // Typed extras are what "other" means, so they bring the category with them.
  const categories = [
    ...new Set([...interests.categories, ...(other.length ? (['other'] as const) : [])]),
  ];
  if (categories.length === 0) return { ok: false, reason: 'nothing_given' };
  await deps.store.users.setInterests(user.id, { categories, other });

  const finishing = user.onboardingStep === 'awaiting_interests';
  if (finishing) await deps.store.users.update(user.id, { onboardingStep: 'active' });
  return { ok: true, onboardingJustCompleted: finishing };
}

/** Details asked for later, right before a first match, plus name corrections. */
export async function updateProfile(
  deps: Deps,
  user: User,
  patch: { firstName?: string; skillLevel?: string; homeArea?: string; availability?: string },
): Promise<{ ok: true } | { ok: false; reason: 'invalid_name' | NameProblem }> {
  const changes: Parameters<Deps['store']['users']['update']>[1] = {};
  if (patch.firstName !== undefined) {
    const firstName = cleanFirstName(patch.firstName);
    if (!firstName) return { ok: false, reason: 'invalid_name' };
    const checked = await checkNewName(deps, user, patch.firstName, firstName);
    if (!checked.ok) return checked;
    changes.firstName = firstName;
    if (checked.changedAt) changes.nameChangedAt = checked.changedAt;
  }
  if (patch.skillLevel !== undefined) changes.skillLevel = patch.skillLevel.slice(0, 60);
  if (patch.homeArea !== undefined) changes.homeArea = patch.homeArea.slice(0, 80);
  if (patch.availability !== undefined) changes.availability = patch.availability.slice(0, 120);
  if (Object.keys(changes).length > 0) await deps.store.users.update(user.id, changes);
  return { ok: true };
}

/** Stops all texts to this user. Their data is kept so they can come back. */
export async function optOut(deps: Deps, user: User): Promise<User> {
  const updated = await deps.store.users.update(user.id, { optedOutAt: deps.clock.now() });
  // A yes they gave but never took up in a group chat goes back to the game.
  await releaseSpotsOnOptOut(deps, updated);
  return updated;
}

export async function optBackIn(deps: Deps, user: User): Promise<User> {
  return deps.store.users.update(user.id, { optedOutAt: null });
}

/** Longest request kept from signup, in the person's words. */
const PENDING_REQUEST_MAX_CHARS = 200;

export type SaveRequestResult =
  { ok: true; saved: boolean } | { ok: false; reason: 'already_signed_up' };

/**
 * Keeps something a person asked for before they finished signing up ("need 2
 * for hoops tonight"), so it is picked up once they are set up rather than
 * promised and forgotten. An empty request forgets it (they no longer want it).
 * Someone already signed up files requests directly instead.
 */
export async function saveRequestForLater(
  deps: Deps,
  user: User,
  request: string,
): Promise<SaveRequestResult> {
  const text = request.trim().slice(0, PENDING_REQUEST_MAX_CHARS);
  if (!text) {
    await deps.store.users.update(user.id, { pendingRequest: null, pendingRequestAt: null });
    return { ok: true, saved: false };
  }
  if (user.onboardingStep === 'active') return { ok: false, reason: 'already_signed_up' };
  await deps.store.users.update(user.id, {
    pendingRequest: text,
    pendingRequestAt: deps.clock.now(),
  });
  return { ok: true, saved: true };
}

/** A request saved during signup, if it is recent enough to still mean anything. */
export function freshPendingRequest(deps: Deps, user: User): string | null {
  if (!user.pendingRequest || !user.pendingRequestAt) return null;
  const age = deps.clock.now().getTime() - user.pendingRequestAt.getTime();
  return age <= deps.settings.pendingRequestTtlMs ? user.pendingRequest : null;
}
