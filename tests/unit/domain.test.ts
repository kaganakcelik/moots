import { describe, expect, it } from 'vitest';
import { nudgeTime, type NudgeRules } from '../../src/domain/followUp.js';
import { requestExpiry, selectWave } from '../../src/domain/matching.js';
import { cleanRequestText } from '../../src/domain/requestText.js';
import {
  hasBlockedLanguage,
  hasBlockedName,
  looksPrivate,
} from '../../src/domain/contentFilter.js';
import { canJoinGame } from '../../src/domain/gender.js';
import {
  deferPastQuietHours,
  describeWhen,
  isQuietTime,
  isSameLocalDay,
} from '../../src/domain/time.js';
import type { Candidate } from '../../src/domain/types.js';
import { parseUtEmail } from '../../src/domain/utEmail.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TZ = 'America/Chicago';
const QUIET = { start: 23, end: 8, timeZone: TZ };

/** Builds an instant from an Austin wall-clock time in October (UTC-5). */
const austin = (iso: string) => new Date(`${iso}-05:00`);

describe('parseUtEmail', () => {
  it.each([
    ['abc123@my.utexas.edu', 'abc123@my.utexas.edu'],
    ['abc123@eid.utexas.edu', 'abc123@eid.utexas.edu'],
    ['jane@utexas.edu', 'jane@utexas.edu'],
    ['jane@cs.utexas.edu', 'jane@cs.utexas.edu'],
    ['Jane.Doe@UTEXAS.EDU', 'jane.doe@utexas.edu'],
    ['its jane@utexas.edu thanks', 'jane@utexas.edu'],
    ['my email is jane@austin.utexas.edu.', 'jane@austin.utexas.edu'],
  ])('accepts %s', (input, expected) => {
    expect(parseUtEmail(input)).toEqual({ ok: true, email: expected });
  });

  it.each([
    'jane@fakeutexas.edu',
    'jane@utexas.edu.gmail.com',
    'jane@gmail.com',
    'jane@utexas.com',
    'jane@notutexas.edu',
  ])('rejects %s as not UT', (input) => {
    expect(parseUtEmail(input)).toEqual({ ok: false, reason: 'not_ut' });
  });

  it('reports when there is no address at all', () => {
    expect(parseUtEmail('idk')).toEqual({ ok: false, reason: 'no_email' });
  });
});

describe('quiet hours', () => {
  it('covers 11pm to 8am local', () => {
    expect(isQuietTime(austin('2026-10-12T22:59:00'), QUIET)).toBe(false);
    expect(isQuietTime(austin('2026-10-12T23:00:00'), QUIET)).toBe(true);
    expect(isQuietTime(austin('2026-10-13T03:00:00'), QUIET)).toBe(true);
    expect(isQuietTime(austin('2026-10-13T07:59:00'), QUIET)).toBe(true);
    expect(isQuietTime(austin('2026-10-13T08:00:00'), QUIET)).toBe(false);
  });

  it('defers a late-night time to 8am the next morning', () => {
    expect(deferPastQuietHours(austin('2026-10-12T23:30:00'), QUIET)).toEqual(
      austin('2026-10-13T08:00:00'),
    );
    expect(deferPastQuietHours(austin('2026-10-13T03:15:00'), QUIET)).toEqual(
      austin('2026-10-13T08:00:00'),
    );
  });

  it('leaves a daytime time alone', () => {
    const noon = austin('2026-10-12T12:00:00');
    expect(deferPastQuietHours(noon, QUIET)).toEqual(noon);
  });
});

describe('nudgeTime', () => {
  const rules: NudgeRules = {
    level1DelayMs: 6 * HOUR,
    level2DelayMs: 15 * MINUTE,
    minDelayMs: 3 * MINUTE,
    quiet: QUIET,
  };
  const noon = austin('2026-10-12T12:00:00');

  it('never nudges at level 0', () => {
    expect(nudgeTime(0, noon, rules)).toBeNull();
  });

  it('nudges level 1 after 6 hours', () => {
    expect(nudgeTime(1, noon, rules)).toEqual(austin('2026-10-12T18:00:00'));
  });

  it('nudges level 2 after 15 minutes', () => {
    expect(nudgeTime(2, noon, rules)).toEqual(austin('2026-10-12T12:15:00'));
  });

  it('holds a nudge that would land overnight until morning', () => {
    // Sent 9pm, due 3am, delivered 8am.
    expect(nudgeTime(1, austin('2026-10-12T21:00:00'), rules)).toEqual(
      austin('2026-10-13T08:00:00'),
    );
  });

  it('shortens level 2 when the deadline is close', () => {
    // 40 minutes left: wait a quarter of that.
    const deadline = new Date(noon.getTime() + 40 * MINUTE);
    expect(nudgeTime(2, noon, rules, deadline)).toEqual(new Date(noon.getTime() + 10 * MINUTE));
  });

  it('never shortens level 2 below the minimum', () => {
    const deadline = new Date(noon.getTime() + 8 * MINUTE);
    expect(nudgeTime(2, noon, rules, deadline)).toEqual(new Date(noon.getTime() + 3 * MINUTE));
  });

  it('skips a nudge that would land at or after the deadline', () => {
    const deadline = new Date(noon.getTime() + 2 * MINUTE);
    expect(nudgeTime(2, noon, rules, deadline)).toBeNull();
    expect(nudgeTime(1, noon, rules, new Date(noon.getTime() + HOUR))).toBeNull();
  });
});

describe('describeWhen', () => {
  const now = austin('2026-10-12T15:00:00'); // a Monday

  it('says tonight for this evening', () => {
    expect(describeWhen(austin('2026-10-12T19:00:00'), now, TZ)).toBe('7pm tonight');
  });
  it('says today for this afternoon', () => {
    expect(describeWhen(austin('2026-10-12T16:30:00'), now, TZ)).toBe('4:30pm today');
  });
  it('says tomorrow', () => {
    expect(describeWhen(austin('2026-10-13T18:00:00'), now, TZ)).toBe('tomorrow at 6pm');
  });
  it('names the weekday further out', () => {
    expect(describeWhen(austin('2026-10-17T10:00:00'), now, TZ)).toBe('saturday at 10am');
  });
});

describe('selectWave', () => {
  const candidate = (userId: string, invitesLast24h = 0, last?: string): Candidate => ({
    userId,
    matchesInterest: true,
    invitesLast24h,
    lastInvitedAt: last ? new Date(last) : null,
  });
  const other = (userId: string, invitesLast24h = 0): Candidate => ({
    ...candidate(userId, invitesLast24h),
    matchesInterest: false,
  });
  const rules = { waveSize: 5, maxInvitesPerDay: 2, firstWave: false, seed: 'request-1' };
  const ids = (picked: Candidate[]) => picked.map((c) => c.userId);

  it('takes at most the wave size', () => {
    const all = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => candidate(id));
    expect(selectWave(all, rules)).toHaveLength(5);
  });

  it('leaves out anyone at the daily invite cap, matches or not', () => {
    const picked = selectWave(
      [candidate('a', 2), candidate('b', 1), other('x', 2), other('y', 0)],
      rules,
    );
    expect(ids(picked)).toEqual(['b', 'y']);
  });

  it('asks people who have waited longest first', () => {
    const picked = selectWave(
      [
        candidate('recent', 0, '2026-10-12T10:00:00Z'),
        candidate('never'),
        candidate('older', 0, '2026-10-10T10:00:00Z'),
      ],
      { ...rules, waveSize: 2 },
    );
    expect(ids(picked)).toEqual(['never', 'older']);
  });

  it('gives matches the first wave to themselves, even when there are only a few', () => {
    const picked = selectWave([other('x'), candidate('a'), other('y'), candidate('b')], {
      ...rules,
      firstWave: true,
    });
    expect(ids(picked)).toEqual(['a', 'b']);
  });

  it('fills later waves with everyone else once matches run short', () => {
    const picked = selectWave([other('x'), candidate('a'), other('y'), other('z')], rules);
    expect(ids(picked)[0]).toBe('a');
    expect(ids(picked).slice(1).sort()).toEqual(['x', 'y', 'z']);
  });

  it('goes straight to everyone else when nobody listed the activity', () => {
    const picked = selectWave([other('x'), other('y')], { ...rules, firstWave: true });
    expect(ids(picked).sort()).toEqual(['x', 'y']);
  });

  it('orders everyone else the same way every time for one request, differently across requests', () => {
    const others = Array.from({ length: 20 }, (_, i) => other(`u${i}`));
    const once = ids(selectWave(others, rules));
    expect(ids(selectWave([...others].reverse(), rules))).toEqual(once);
    expect(ids(selectWave(others, { ...rules, seed: 'request-2' }))).not.toEqual(once);
  });
});

describe('cleanRequestText', () => {
  const clean = (raw: string | null) => cleanRequestText(raw, 80);

  it('keeps a short plain note', () => {
    expect(clean('texas vs ou')).toBe('texas vs ou');
    expect(clean('  chill run,\n 9 min pace ')).toBe('chill run, 9 min pace');
  });

  it('removes links, phone numbers and email addresses', () => {
    expect(clean('texas vs ou, tickets at https://seatgeek.com/abc')).toBe(
      'texas vs ou, tickets at',
    );
    expect(clean('bring a racket. text me 512-555-0100')).toBe('bring a racket. text me');
    expect(clean('dm sam@gmail.com for details')).toBe('dm for details');
    expect(clean('see venmo.com/sam')).toBe('see');
  });

  it('keeps numbers that are not phone numbers', () => {
    expect(clean('first to 21, 3v3')).toBe('first to 21, 3v3');
  });

  it('turns double quotes into single ones, since the note is shown in quotes', () => {
    expect(clean('the "big" game')).toBe("the 'big' game");
  });

  it('cuts a long note at a word', () => {
    const note = clean(
      'we are going to tailgate first near the stadium then head in for the game at kickoff',
    );
    expect(note!.length).toBeLessThanOrEqual(80);
    expect(note).toBe(
      'we are going to tailgate first near the stadium then head in for the game at',
    );
  });

  it('returns null when nothing is left', () => {
    expect(clean(null)).toBeNull();
    expect(clean('  ')).toBeNull();
    expect(clean('https://example.com')).toBeNull();
  });
});

describe('requestExpiry', () => {
  const rules = { closeBeforeStartMs: 15 * MINUTE, minOpenMs: 20 * MINUTE };
  const now = austin('2026-10-12T15:00:00');

  it('closes shortly before a later start', () => {
    expect(requestExpiry(austin('2026-10-12T19:00:00'), now, rules)).toEqual(
      austin('2026-10-12T18:45:00'),
    );
  });

  it('keeps a right-now request open for a minimum stretch', () => {
    expect(requestExpiry(now, now, rules)).toEqual(austin('2026-10-12T15:20:00'));
  });
});

describe('content filter (layer 1)', () => {
  it('blocks slurs and explicit terms, including common dodges', () => {
    for (const text of [
      'f4ggot',
      'f.a.g.g.o.t',
      'need a threesome',
      'send nudes',
      'h0okup tonight',
    ]) {
      expect(hasBlockedLanguage(text), text).toBe(true);
    }
  });

  it('leaves ordinary words alone, even ones that contain rude ones', () => {
    for (const text of [
      'Cockrell',
      'Dick',
      'Sussex',
      'cumberland',
      'scumbag',
      'texas vs ou',
      'Sex Pistols',
      'lets fucking hoop',
    ]) {
      expect(hasBlockedLanguage(text), text).toBe(false);
    }
  });

  it('blocks names that are or hide a slur, including sound-alikes', () => {
    for (const name of ['Negus', 'negus', 'n1gga', 'Niqqa', 'GigaN166a', 'kneegrow', 'f4ggot']) {
      expect(hasBlockedName(name), name).toBe(true);
    }
  });

  it('allows real names that look close to one', () => {
    for (const name of ['Nigel', 'Nico', 'Negin', 'Nygaard', 'Kagan', 'Aaditya', 'Dick', 'Qasim']) {
      expect(hasBlockedName(name), name).toBe(false);
    }
  });

  it('flags plain homes as locations, but not shared or public spaces', () => {
    for (const place of [
      'my place',
      'my apt',
      "sam's apartment",
      'room 312',
      'apt 4b',
      'come over',
      '2501 Nueces St',
    ]) {
      expect(looksPrivate(place), place).toBe(true);
    }
    for (const place of [
      'jester lounge',
      'kinsolving study room',
      'gregory gym',
      'the rec',
      'pcl 3rd floor',
    ]) {
      expect(looksPrivate(place), place).toBe(false);
    }
  });
});

describe('isSameLocalDay', () => {
  const tz = 'America/Chicago';
  it('compares calendar days in the local zone, not UTC', () => {
    // 11pm and 1am Austin time straddle local midnight but share a UTC day...
    expect(
      isSameLocalDay(new Date('2026-10-13T04:00:00Z'), new Date('2026-10-13T06:00:00Z'), tz),
    ).toBe(false);
    // ...while 9am and 11pm Austin time fall on different UTC days.
    expect(
      isSameLocalDay(new Date('2026-10-12T14:00:00Z'), new Date('2026-10-13T04:00:00Z'), tz),
    ).toBe(true);
  });
});

describe('canJoinGame', () => {
  it('lets only that gender into a same-gender game', () => {
    expect(canJoinGame('female', 'female', 'any')).toBe(true);
    expect(canJoinGame('female', 'female', 'same')).toBe(true);
    expect(canJoinGame('female', 'male', 'any')).toBe(false);
    expect(canJoinGame('female', null, null)).toBe(false);
  });
  it('keeps anyone who wants their own gender only out of a mixed game', () => {
    expect(canJoinGame(null, 'male', 'any')).toBe(true);
    expect(canJoinGame(null, 'undisclosed', 'any')).toBe(true);
    expect(canJoinGame(null, null, null)).toBe(true);
    expect(canJoinGame(null, 'male', 'same')).toBe(false);
  });
});
