/**
 * The two signup questions, asked as iMessage polls.
 *
 * After someone gives their name, code sends the gender poll ("who do you
 * want to meet up with?"), then, once that is answered, the interests poll
 * (sports, hanging out, studying, other). Taps come back one at a time,
 * selected or unselected, with no "done" button, so each tap updates what is
 * chosen and pushes back a short timer (`pollSettleMs`). When it fires, the
 * answers are saved and signup moves on. All of this is code; the AI only
 * handles people who type their answers instead.
 */
import {
  categoryFromLabel,
  INTEREST_CATEGORIES,
  INTEREST_CATEGORY_IDS,
  type InterestCategory,
} from '../domain/activities.js';
import { GENDER_POLL_OPTIONS, genderOption } from '../domain/gender.js';
import type { User } from '../domain/types.js';
import * as copy from './copy.js';
import type { Deps } from './deps.js';
import { conversationLock, type InboundPayload, JOB_KINDS } from './jobs.js';
import { freshPendingRequest, setGender, setInterests } from './onboarding.js';
import { sendText } from './outbox.js';

/**
 * Sends the poll for the signup step this user is on, if they have not been
 * sent it. Safe to call after every turn: each poll goes out at most once.
 */
export async function sendSignupPollIfDue(deps: Deps, user: User): Promise<void> {
  if (user.optedOutAt) return;
  if (user.onboardingStep === 'awaiting_gender' && !user.genderPollId) {
    const options = GENDER_POLL_OPTIONS.map((o) => o.label);
    const id = await sendPoll(deps, user, 'gender', copy.GENDER_POLL_TITLE, options);
    if (id) await deps.store.users.update(user.id, { genderPollId: id, genderPollChoice: null });
  }
  if (user.onboardingStep === 'awaiting_interests' && !user.interestsPollId) {
    const options = INTEREST_CATEGORY_IDS.map((c) => INTEREST_CATEGORIES[c].label);
    const id = await sendPoll(deps, user, 'interests', copy.POLL_TITLE, options);
    if (id) await deps.store.users.update(user.id, { interestsPollId: id, pollChoices: [] });
  }
}

async function sendPoll(
  deps: Deps,
  user: User,
  which: 'gender' | 'interests',
  title: string,
  options: string[],
): Promise<string | null> {
  const sent = await sendText(deps, user, `(poll) ${title}: ${options.join(' / ')}`, {
    kind: 'template',
    // No answer is worth one nudge, hours later, about the same question.
    level: 1,
    idempotencyKey: `${which}-poll:${user.id}`,
    poll: { title, options },
  });
  return sent?.providerMessageId ?? null;
}

/** Records one tap on a signup poll and restarts the short wait before saving. */
export async function recordPollVote(
  deps: Deps,
  user: User,
  vote: NonNullable<InboundPayload['pollVote']>,
): Promise<void> {
  if (user.genderPollId && vote.pollId === user.genderPollId) {
    if (!genderOption(vote.option)) return;
    // One answer: the option tapped last wins; untapping it clears it.
    const choice = vote.selected
      ? vote.option
      : user.genderPollChoice === vote.option
        ? null
        : user.genderPollChoice;
    await deps.store.users.update(user.id, { genderPollChoice: choice });
  } else if (user.interestsPollId && vote.pollId === user.interestsPollId) {
    const category = categoryFromLabel(vote.option);
    if (!category) return;
    const current = new Set(user.pollChoices ?? []);
    if (vote.selected) current.add(category);
    else current.delete(category);
    const choices = INTEREST_CATEGORY_IDS.filter((c) => current.has(c));
    await deps.store.users.update(user.id, { pollChoices: choices });
  } else {
    // Taps on any other poll (an old one, a test) mean nothing.
    return;
  }

  const now = deps.clock.now();
  const lock = conversationLock(user.phone);
  await deps.store.jobs.cancel(JOB_KINDS.pollSettle, lock, now);
  await deps.store.jobs.enqueue({
    kind: JOB_KINDS.pollSettle,
    payload: { userId: user.id },
    runAt: new Date(now.getTime() + deps.settings.pollSettleMs),
    lockKey: lock,
  });
}

/**
 * Saves what is tapped once they have stopped tapping. Run by the
 * `poll_settle` job. A gender answer during signup moves them on to the
 * interests poll; an interests answer finishes signup. Taps after signup
 * just update what is saved.
 */
export async function settleSignupPolls(deps: Deps, userId: string): Promise<void> {
  const user = await deps.store.users.findById(userId);
  if (!user) return;
  await settleGender(deps, user);
  const current = (await deps.store.users.findById(userId)) ?? user;
  await settleInterests(deps, current);
}

async function settleGender(deps: Deps, user: User): Promise<void> {
  const answer = user.genderPollChoice ? genderOption(user.genderPollChoice) : null;
  if (!answer) return;
  const unchanged = user.gender === answer.gender && user.genderPreference === answer.preference;
  if (unchanged && user.onboardingStep !== 'awaiting_gender') return;

  const wasAsking = user.onboardingStep === 'awaiting_gender';
  await setGender(deps, user, answer);
  if (!wasAsking) return;

  // On to interests: a short line, then the poll right under it.
  const next = (await deps.store.users.findById(user.id)) ?? user;
  await sendText(deps, next, copy.INTERESTS_LEAD_IN, {
    kind: 'template',
    idempotencyKey: `interests-lead-in:${user.id}`,
  });
  await sendSignupPollIfDue(deps, next);
}

async function settleInterests(deps: Deps, user: User): Promise<void> {
  const choices: InterestCategory[] = user.pollChoices ?? [];
  if (choices.length === 0) return;

  const { other } = await deps.store.users.getInterests(user.id);
  const result = await setInterests(deps, user, { categories: choices, other });
  if (!result.ok || !result.onboardingJustCompleted) return;

  const finished = (await deps.store.users.findById(user.id)) ?? user;
  const pending = freshPendingRequest(deps, finished);
  const texts: { body: string; level: 0 | 1 | 2 }[] = pending
    ? [{ body: copy.stillWantIt(pending), level: 2 }]
    : [
        {
          body: deps.tosUrl ? `${copy.USAGE_EXAMPLE}\n${deps.tosUrl}` : copy.USAGE_EXAMPLE,
          level: 0,
        },
      ];
  if (choices.includes('other') && other.length === 0) {
    texts.push({ body: copy.WHAT_IS_OTHER, level: 1 });
  }
  for (const [i, { body, level }] of texts.entries()) {
    await sendText(deps, finished, body, {
      kind: 'template',
      level,
      idempotencyKey: `poll-settled:${user.id}:${i}`,
    });
  }
}
