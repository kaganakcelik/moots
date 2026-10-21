/**
 * The interests question at signup, asked as an iMessage poll.
 *
 * After someone gives their name, code sends a poll (sports, hanging out,
 * studying, other) right after the AI's reply. Taps come back one at a time,
 * selected or unselected, with no "done" button, so each tap updates what is
 * chosen and pushes back a short timer (`pollSettleMs`). When it fires, the
 * choices are saved, signup finishes and the usage example goes out. All of
 * this is code; the AI only handles people who type their answer instead.
 */
import {
  categoryFromLabel,
  INTEREST_CATEGORIES,
  INTEREST_CATEGORY_IDS,
  type InterestCategory,
} from '../domain/activities.js';
import type { User } from '../domain/types.js';
import * as copy from './copy.js';
import type { Deps } from './deps.js';
import { conversationLock, type InboundPayload, JOB_KINDS } from './jobs.js';
import { freshPendingRequest, setInterests } from './onboarding.js';
import { sendText } from './outbox.js';

/**
 * Sends the interests poll if this user is at the interests step and has not
 * been sent one. Safe to call after every turn: it sends at most once.
 */
export async function sendInterestsPollIfDue(deps: Deps, user: User): Promise<void> {
  if (user.onboardingStep !== 'awaiting_interests' || user.interestsPollId || user.optedOutAt) {
    return;
  }
  const options = INTEREST_CATEGORY_IDS.map((c) => INTEREST_CATEGORIES[c].label);
  const sent = await sendText(deps, user, `(poll) ${copy.POLL_TITLE}: ${options.join(' / ')}`, {
    kind: 'template',
    // No answer is worth one nudge, hours later, about the same question.
    level: 1,
    idempotencyKey: `interests-poll:${user.id}`,
    poll: { title: copy.POLL_TITLE, options },
  });
  if (sent?.providerMessageId) {
    await deps.store.users.update(user.id, {
      interestsPollId: sent.providerMessageId,
      pollChoices: [],
    });
  }
}

/** Records one tap on the interests poll and restarts the short wait before saving. */
export async function recordPollVote(
  deps: Deps,
  user: User,
  vote: NonNullable<InboundPayload['pollVote']>,
): Promise<void> {
  // Taps on any other poll (an old one, a test) mean nothing.
  if (!user.interestsPollId || vote.pollId !== user.interestsPollId) return;
  const category = categoryFromLabel(vote.option);
  if (!category) return;

  const current = new Set(user.pollChoices ?? []);
  if (vote.selected) current.add(category);
  else current.delete(category);
  const choices = INTEREST_CATEGORY_IDS.filter((c) => current.has(c));
  await deps.store.users.update(user.id, { pollChoices: choices });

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
 * Saves what is tapped once they have stopped tapping. During signup this
 * finishes it: the usage example goes out (or, if they asked for something
 * before signing up, whether they still want it), and if they picked "other"
 * they are asked what it is. After signup it just updates their interests.
 * Run by the `poll_settle` job.
 */
export async function settleInterestsPoll(deps: Deps, userId: string): Promise<void> {
  const user = await deps.store.users.findById(userId);
  const choices: InterestCategory[] = user?.pollChoices ?? [];
  if (!user || choices.length === 0) return;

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
