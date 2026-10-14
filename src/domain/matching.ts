/**
 * Who gets invited, and when a request stops looking.
 *
 * Pure rules with no I/O. The database supplies the candidates (onboarded,
 * not opted out, not the requester, not already invited), each marked by
 * whether they listed the request's activity. This module applies the daily
 * cap, orders them and cuts a wave.
 */
import type { Candidate } from './types.js';

export interface WaveRules {
  waveSize: number;
  maxInvitesPerDay: number;
  /** True for a request's first wave, which goes only to matches when there are any. */
  firstWave: boolean;
  /** Fixes the random order of non-matches for one request (its id), so retries and tests agree. */
  seed: string;
}

/**
 * Picks the next wave of people to invite.
 *
 * People who listed the activity come first, longest-uninvited first, so the
 * same few are not pinged for every request. When they run short, the rest
 * of the user base fills in, in random order: a request should not die just
 * because few people listed that sport. Matches always get the first wave to
 * themselves, so a spot goes to someone who wants it before anyone else is
 * asked. Only when nobody listed it does the first wave go to everyone else.
 */
export function selectWave(candidates: readonly Candidate[], rules: WaveRules): Candidate[] {
  const open = candidates.filter((c) => c.invitesLast24h < rules.maxInvitesPerDay);
  const matches = open
    .filter((c) => c.matchesInterest)
    .sort((a, b) => {
      const at = a.lastInvitedAt?.getTime() ?? 0;
      const bt = b.lastInvitedAt?.getTime() ?? 0;
      return at - bt || a.userId.localeCompare(b.userId);
    });
  if (rules.firstWave && matches.length > 0) return matches.slice(0, rules.waveSize);

  const others = open
    .filter((c) => !c.matchesInterest)
    .map((c) => ({ c, key: shuffleKey(rules.seed, c.userId) }))
    .sort((a, b) => a.key - b.key || a.c.userId.localeCompare(b.c.userId))
    .map(({ c }) => c);
  return [...matches, ...others].slice(0, rules.waveSize);
}

/**
 * A stable pseudo-random number for one user within one request (FNV-1a).
 * Gives a random-looking order that is the same every time it is computed.
 */
function shuffleKey(seed: string, userId: string): number {
  let hash = 0x811c9dc5;
  for (const char of `${seed}:${userId}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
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
