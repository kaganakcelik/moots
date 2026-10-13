/**
 * Who gets invited, and when a request stops looking.
 *
 * Pure rules with no I/O. The database supplies the candidates (verified,
 * interested, not opted out, not already invited); this module applies the
 * daily cap, ranks them and cuts a wave.
 */
import type { Candidate } from './types.js';

/**
 * Picks the next wave of people to invite.
 *
 * People who have gone longest without an invite come first, so the same few
 * users are not pinged for every request. Ties break on id to keep the result
 * deterministic and testable.
 */
export function selectWave(
  candidates: readonly Candidate[],
  waveSize: number,
  maxInvitesPerDay: number,
): Candidate[] {
  return candidates
    .filter((c) => c.invitesLast24h < maxInvitesPerDay)
    .slice()
    .sort((a, b) => {
      const at = a.lastInvitedAt?.getTime() ?? 0;
      const bt = b.lastInvitedAt?.getTime() ?? 0;
      return at - bt || a.userId.localeCompare(b.userId);
    })
    .slice(0, waveSize);
}

export interface RequestWindowRules {
  closeBeforeStartMs: number;
  minOpenMs: number;
}

/**
 * When a request stops looking for people.
 *
 * Normally a little before the start, so the group chat exists in time to be
 * useful. A request for "right now" would close immediately under that rule,
 * so it always stays open for a minimum stretch.
 */
export function requestExpiry(startsAt: Date, now: Date, rules: RequestWindowRules): Date {
  return new Date(
    Math.max(startsAt.getTime() - rules.closeBeforeStartMs, now.getTime() + rules.minOpenMs),
  );
}
