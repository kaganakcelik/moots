/**
 * Follow-up levels: when moots nudges after a text goes unanswered.
 *
 * Every text moots sends carries a level:
 *   0  no reply needed, never nudge        ("done, you're out of tonight's game")
 *   1  reply wanted, no rush               ("what's your utexas email?")
 *   2  reply wanted soon                   ("what time and where tonight?")
 *
 * The AI chooses the level because it knows whether it just asked a question.
 * This module turns a level into a time, and code enforces it.
 * See docs/follow-up-levels.md.
 */
import type { FollowUpLevel } from './types.js';
import { deferPastQuietHours, type QuietHours } from './time.js';

export interface NudgeRules {
  level1DelayMs: number;
  level2DelayMs: number;
  /** Floor for level 2 when it is shortened to fit an approaching deadline. */
  minDelayMs: number;
  quiet: QuietHours;
}

/**
 * When to nudge for a text sent at `sentAt`, or null for no nudge.
 *
 * @param deadline The moment a reply stops being useful, usually the event
 *   start. Level 2 waits a quarter of the time remaining when that is shorter
 *   than its normal delay, and no nudge is scheduled at or past the deadline.
 */
export function nudgeTime(
  level: FollowUpLevel,
  sentAt: Date,
  rules: NudgeRules,
  deadline?: Date | null,
): Date | null {
  if (level === 0) return null;

  let delay = level === 1 ? rules.level1DelayMs : rules.level2DelayMs;
  if (level === 2 && deadline) {
    const remaining = deadline.getTime() - sentAt.getTime();
    delay = Math.max(rules.minDelayMs, Math.min(delay, remaining / 4));
  }

  const at = deferPastQuietHours(new Date(sentAt.getTime() + delay), rules.quiet);
  if (deadline && at.getTime() >= deadline.getTime()) return null;
  return at;
}
