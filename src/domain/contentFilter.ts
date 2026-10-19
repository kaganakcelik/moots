/**
 * Layer 1 of keeping what one user types away from other users clean: a small,
 * deterministic check in code.
 *
 * It only blocks what is never innocent (slurs, explicit sexual terms) and
 * locations that are plainly someone's home. It is deliberately not a general
 * swear filter: broad word lists block real things, like UT's Cockrell School
 * of Engineering or someone named Dick. Judging meaning is layer 2, the
 * separate AI check (`ports/services.ts` Moderator). This layer is the
 * backstop that cannot be talked around and works when the AI does not.
 */

/**
 * Terms that are never innocent in a name, place or plan. Matched as whole
 * words after normalizing, so they do not fire inside longer words.
 */
const BLOCKED_TERMS = [
  // Slurs.
  'nigger',
  'nigga',
  'faggot',
  'fag',
  'retard',
  'tranny',
  'kike',
  'chink',
  'spic',
  'wetback',
  'gook',
  'dyke',
  // Explicit sexual terms.
  'porn',
  'blowjob',
  'handjob',
  'cum',
  'cumshot',
  'pussy',
  'cock',
  'dildo',
  'orgy',
  'threesome',
  'nudes',
  'hookup',
  'hooking up',
] as const;

/** Letters people swap in to get around filters: "fvck", "sh1t", "a$$". */
const LOOKALIKES: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
  '!': 'i',
  v: 'u',
};

/**
 * Lowercases, maps lookalike characters, drops separators placed inside
 * words ("f.u.c.k", "f u c k") and squeezes stretched letters ("fuuuck").
 */
export function normalizeForFilter(text: string): string {
  const mapped = [...text.toLowerCase()].map((c) => LOOKALIKES[c] ?? c).join('');
  return (
    mapped
      // "f.u.c.k" and "f-u-c-k": single letters joined by punctuation.
      .replace(/\b(?:[a-z][.\-_*]){2,}[a-z]\b/g, (m) => m.replace(/[.\-_*]/g, ''))
      // "f u c k": single letters separated by spaces.
      .replace(/\b(?:[a-z] ){2,}[a-z]\b/g, (m) => m.replace(/ /g, ''))
      .replace(/(.)\1{2,}/g, '$1')
      .replace(/[^a-z0-9 ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Lookalike mapping turns "v" into "u", which would also mangle real words
 * ("vs" becomes "us"). Terms are checked against both forms.
 */
function forms(text: string): string[] {
  const plain = text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/(.)\1{2,}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return [plain, normalizeForFilter(text)];
}

/** True if the text contains a blocked term as a whole word. */
export function hasBlockedLanguage(text: string): boolean {
  return forms(text).some((form) =>
    BLOCKED_TERMS.some((term) => new RegExp(`(^| )${term}s?( |$)`).test(form)),
  );
}

/**
 * Slurs and their sound-alikes, checked only in names and matched anywhere in
 * the name, not just as whole words: a name has no reason to contain one, and
 * dodges hide them inside made-up names ("GigaN166a"). Places and notes keep
 * the whole-word check, where substrings would block real things (Montenegro).
 * Real names that look close (Nigel, Negin) contain none of these.
 */
const BLOCKED_IN_NAMES = ['nigg', 'nibba', 'negus', 'negro', 'kneegrow'] as const;

/** Digits and letters swapped in for a "g" in names: "n166a", "niqqa". */
const NAME_LOOKALIKES: Record<string, string> = { '6': 'g', '9': 'g', q: 'g' };

/** True if a name is, contains or sounds like a slur, or uses a blocked term. */
export function hasBlockedName(name: string): boolean {
  if (hasBlockedLanguage(name)) return true;
  const squeezed = [...name.toLowerCase()]
    .map((c) => NAME_LOOKALIKES[c] ?? LOOKALIKES[c] ?? c)
    .join('')
    .replace(/[^a-z]/g, '');
  return BLOCKED_IN_NAMES.some((term) => squeezed.includes(term));
}

/**
 * True if a location is plainly someone's home: "my place", "my room", "my
 * apartment", "room 312", "apt 4b" or a street address. Shared parts of a
 * dorm ("Jester lounge", "Kinsolving study room") are fine; the AI check
 * judges anything this misses.
 */
export function looksPrivate(location: string): boolean {
  const l = location.toLowerCase();
  const patterns = [
    /\b(my|our|his|her|their)\s+(place|room|apartment|apt|house|home|crib|dorm( room)?|condo|unit|bedroom)\b/,
    /\b[a-z]+'s\s+(place|room|apartment|apt|house|home|crib|dorm room|condo|unit|bedroom)\b/,
    /\b(room|rm|apt|apartment|unit|suite)\s*#?\s*\d+[a-z]?\b/,
    /#\s*\d+[a-z]?\b/,
    /\bcome over\b/,
    /\b\d{2,5}\s+([a-z]+\s){0,3}(st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|ln|lane|way|ct|court|pkwy|parkway|trl|trail)\b/,
  ];
  return patterns.some((p) => p.test(l));
}
