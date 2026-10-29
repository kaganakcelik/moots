/**
 * One-to-one conversations: handling an inbound text and sending a nudge.
 *
 * `handleInbound` is the entry point for everything a user says. It is run by
 * the `inbound` job, one at a time per phone number, so two quick texts from
 * the same person are always handled in order.
 */
import { isRestricted } from '../domain/restriction.js';
import type { User } from '../domain/types.js';
import type { AgentReply, AgentTrigger } from '../ports/services.js';
import { buildTurn } from './agentContext.js';
import * as copy from './copy.js';
import type { Deps } from './deps.js';
import { conversationLock, JOB_KINDS, type InboundPayload } from './jobs.js';
import { optBackIn, optOut } from './onboarding.js';
import { sendText } from './outbox.js';
import { flushPendingPolls, recordPollVote, sendSignupPollIfDue } from './signupPolls.js';
import { createToolExecutor } from './tools.js';

/**
 * Words that stop texts immediately, checked by code before the AI sees the
 * message. Opt-out has to work every time, including when the AI is down.
 */
const STOP_WORDS = new Set(['stop', 'stopall', 'unsubscribe', 'quit', 'end']);

/**
 * When a reply to this user stops being useful: the soonest closing time
 * among their open requests and open invites. Used to shorten level 2 nudges.
 */
async function replyDeadline(deps: Deps, user: User): Promise<Date | null> {
  const [requests, invites] = await Promise.all([
    deps.store.requests.listOpenByRequester(user.id),
    deps.store.invites.listOpenForUser(user.id),
  ]);
  const times = [...requests, ...invites.map((i) => i.request)].map((r) => r.expiresAt.getTime());
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/**
 * Runs the AI for one turn and sends what it wrote.
 * @param idempotencyBase Unique to this turn and stable across a retry of it.
 */
async function runAgentAndReply(
  deps: Deps,
  user: User,
  trigger: AgentTrigger,
  idempotencyBase: string,
): Promise<void> {
  let reply: AgentReply;
  try {
    const turn = await buildTurn(deps, user, trigger);
    reply = await deps.agent.runTurn(turn, createToolExecutor(deps, user.id));
  } catch (error) {
    deps.log.error({ userId: user.id, err: String(error) }, 'agent turn failed');
    await deps.store.flags.create({
      userId: user.id,
      reason: 'agent failure',
      detail: String(error),
      at: deps.clock.now(),
    });
    // A nudge that fails is simply skipped; an unanswered user text is not.
    if (trigger.kind === 'nudge') return;
    reply = { messages: [copy.SOMETHING_BROKE], followUpLevel: 0 };
  }

  // A tool may have changed the user during the turn (opting out, for one).
  const current = (await deps.store.users.findById(user.id)) ?? user;
  const deadline = await replyDeadline(deps, current);
  const isNudge = trigger.kind === 'nudge';

  for (const [index, body] of reply.messages.entries()) {
    const isLast = index === reply.messages.length - 1;
    await sendText(deps, current, body, {
      kind: isNudge ? 'nudge' : 'agent',
      // The follow-up level belongs to the last text of a turn. A nudge is
      // never itself nudged: one nudge per unanswered text.
      level: isLast && !isNudge ? reply.followUpLevel : 0,
      deadline,
      idempotencyKey: `${idempotencyBase}:${index}`,
      // Lets the confirmation through when the AI opted the user out this turn.
      force: current.optedOutAt !== null && !isNudge,
    });
  }

  // Right after they give their name (or a typed gender answer), the next
  // signup question goes out as a poll, below the AI's reply. Code sends
  // each poll at most once.
  const after = (await deps.store.users.findById(user.id)) ?? current;
  await sendSignupPollIfDue(deps, after);
}

/** How many of a user's recent texts to search for the message a tapback is on. */
const REACTION_LOOKBACK = 50;

/**
 * True if a tapback is on one of the invites moots sent this user. Matched by
 * the provider's message id, or failing that by the message's text, since the
 * provider may report either.
 */
async function reactsToInvite(
  deps: Deps,
  userId: string,
  reaction: NonNullable<InboundPayload['reaction']>,
): Promise<boolean> {
  const invites = (await deps.store.messages.recent(userId, REACTION_LOOKBACK)).filter(
    (m) => m.direction === 'outbound' && m.kind === 'invite',
  );
  return invites.some(
    (m) =>
      (reaction.targetId !== null && m.providerMessageId === reaction.targetId) ||
      (reaction.targetText !== null &&
        reaction.targetText.trim() !== '' &&
        m.body.startsWith(reaction.targetText.trim())),
  );
}

/** How many recent texts to search for the "paused" reply. */
const RESTRICTED_LOOKBACK = 50;

/** True if this restriction's "paused" reply has already been sent. */
async function toldRestricted(deps: Deps, user: User): Promise<boolean> {
  const since = user.restrictedAt?.getTime() ?? 0;
  return (await deps.store.messages.recent(user.id, RESTRICTED_LOOKBACK)).some(
    (m) =>
      m.direction === 'outbound' && m.body === copy.RESTRICTED && m.createdAt.getTime() >= since,
  );
}

/**
 * Whether this user has passed the per-person text limit, counting the text
 * just saved. `just_over` is the first text past a limit, which gets the one
 * "slow down" reply; `over` gets nothing.
 */
async function overTextLimit(deps: Deps, user: User): Promise<'ok' | 'just_over' | 'over'> {
  const now = deps.clock.now().getTime();
  const { maxInboundTextsPerHour: perHour, maxInboundTextsPerDay: perDay } = deps.settings;
  const [lastHour, lastDay] = await Promise.all([
    deps.store.messages.countInboundSince(user.id, new Date(now - HOUR_MS)),
    deps.store.messages.countInboundSince(user.id, new Date(now - DAY_MS)),
  ]);
  if (lastHour <= perHour && lastDay <= perDay) return 'ok';
  return lastHour === perHour + 1 || lastDay === perDay + 1 ? 'just_over' : 'over';
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** Handles one text from a user. Run by the `inbound` job. */
export async function handleInbound(deps: Deps, event: InboundPayload): Promise<void> {
  // Group messages are dropped in receiveInbound before they are saved; this
  // guard keeps moots silent in groups even if one ever got this far.
  if (event.isGroup) return;

  const now = deps.clock.now();
  const { store } = deps;
  const found = await store.users.findOrCreateByPhone(event.phone, now);
  let user = found.user;
  // Replies go out from the number they just texted, so keep it current.
  if (event.line && event.line !== user.linePhone) {
    user = await store.users.update(user.id, { linePhone: event.line });
  }

  // A tapback is an answer only when it is on an invite ("👍" means yes). On
  // anything else ("on it", "you're set") it is just a reaction, and handing
  // it to the AI once made it file the same request twice.
  if (event.reaction && !(await reactsToInvite(deps, user.id, event.reaction))) return;

  await store.messages.insert({
    userId: user.id,
    direction: 'inbound',
    kind: 'user',
    body: event.text,
    createdAt: now,
  });
  // They answered, so whatever nudge was pending is no longer needed.
  await store.jobs.cancel(JOB_KINDS.nudge, conversationLock(user.phone), now);

  const word = event.text
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (STOP_WORDS.has(word)) {
    user = await optOut(deps, user);
    await sendText(deps, user, copy.OPTED_OUT, {
      kind: 'template',
      force: true,
      idempotencyKey: `optout:${event.eventId}`,
    });
    return;
  }

  // Someone the team restricted gets one vague reply, then silence, and no AI.
  if (isRestricted(user, now)) {
    if (user.optedOutAt === null && !(await toldRestricted(deps, user))) {
      await sendText(deps, user, copy.RESTRICTED, {
        kind: 'template',
        idempotencyKey: `restricted:${event.eventId}`,
      });
    }
    return;
  }

  // A tap on a signup poll is handled by code; the AI never sees it as a turn.
  if (event.pollVote) {
    await recordPollVote(deps, user, event.pollVote);
    return;
  }

  // Every text past here is a paid AI call, so a flood is cut off. The text is
  // still saved above, so STOP and the history work as usual.
  const limit = await overTextLimit(deps, user);
  if (limit !== 'ok') {
    deps.log.warn({ userId: user.id }, 'text limit reached');
    // Said once, on the first text over; repeating it would answer a flood with a flood.
    if (limit === 'just_over' && user.optedOutAt === null) {
      await sendText(deps, user, copy.SLOW_DOWN, {
        kind: 'template',
        idempotencyKey: `slowdown:${event.eventId}`,
      });
    }
    return;
  }

  // Taps still waiting on their few-second timer are saved first, so the AI
  // sees what they tapped and does not ask again.
  await flushPendingPolls(deps, user);
  user = (await store.users.findById(user.id)) ?? user;

  // Texting again after opting out is how a user comes back. The AI is told,
  // or it reads its own "you won't hear from me again" and acts on that.
  const returning = user.optedOutAt !== null;
  if (returning) user = await optBackIn(deps, user);

  // The "…" bubble while the AI writes, as a person would show. It clears on
  // its own when the reply lands; it is turned off explicitly in case there
  // is no reply.
  await setTyping(deps, user, true);
  try {
    await runAgentAndReply(
      deps,
      user,
      { kind: 'inbound', text: event.text, ...(returning ? { returning: true } : {}) },
      `reply:${event.eventId}`,
    );
  } finally {
    await setTyping(deps, user, false);
  }
  // After the reply, so it never slows one down.
  await setChatBackground(deps, user);
}

/**
 * Puts the chosen background on their chat with moots, once per person, and
 * again only if the setting changes. Cosmetic, so a failure is logged and
 * tried again on their next text.
 */
async function setChatBackground(deps: Deps, user: User): Promise<void> {
  const preset = deps.settings.chatBackground;
  if (!preset || user.chatBackground === preset) return;
  try {
    await deps.messaging.setChatBackground(user.phone, preset, user.linePhone);
    await deps.store.users.update(user.id, { chatBackground: preset });
  } catch (error) {
    deps.log.warn({ userId: user.id, err: String(error) }, 'could not set chat background');
  }
}

/** Shows or hides the typing indicator. Cosmetic, so a failure is logged and ignored. */
async function setTyping(deps: Deps, user: User, typing: boolean): Promise<void> {
  try {
    await deps.messaging.setTyping(user.phone, typing, user.linePhone);
  } catch (error) {
    deps.log.warn({ userId: user.id, err: String(error) }, 'could not set typing indicator');
  }
}

/**
 * Sends a nudge for an unanswered text, if it is still unanswered. Run by the
 * `nudge` job at the time `domain/followUp.ts` computed.
 */
export async function handleNudge(deps: Deps, messageId: string): Promise<void> {
  const { store } = deps;
  const message = await store.messages.findById(messageId);
  if (!message) return;
  const user = await store.users.findById(message.userId);
  if (!user || user.optedOutAt || isRestricted(user, deps.clock.now())) return;

  // Nudge jobs are cancelled when the user replies or moots says something
  // newer, but this check makes the rule hold even if a cancel was missed.
  const latest = await store.messages.latest(user.id);
  if (latest?.id !== message.id) return;

  await runAgentAndReply(deps, user, { kind: 'nudge' }, `nudge:${messageId}`);
}
