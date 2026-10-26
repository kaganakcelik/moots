/**
 * Gender and who someone wants to meet up with.
 *
 * Asked at signup in text, gender first, then (male and female only) whether
 * they want just their own gender or anyone. It is never shown to anyone; it only
 * decides who is invited. A request from someone who wants their own gender
 * only is a same-gender request: only that gender is asked. Anyone else's
 * request is mixed, and only people fine with mixed are asked. So nobody who
 * asked for their own gender ever ends up in a mixed group.
 */

export type Gender = 'male' | 'female' | 'other' | 'undisclosed';
export const GENDERS = ['male', 'female', 'other', 'undisclosed'] as const;

/** `same`: only their own gender. `any`: doesn't matter. */
export type GenderPreference = 'same' | 'any';
export const GENDER_PREFERENCES = ['same', 'any'] as const;

/**
 * The preference that actually applies: only male and female can ask for
 * their own gender. Other and rather-not-say are always mixed.
 */
export function effectivePreference(
  gender: Gender | null,
  preference: GenderPreference | null,
): GenderPreference {
  return (gender === 'male' || gender === 'female') && preference === 'same' ? 'same' : 'any';
}

/** The gender a request is limited to, from its requester at filing, or null for mixed. */
export function requestOnlyGender(
  gender: Gender | null,
  preference: GenderPreference | null,
): 'male' | 'female' | null {
  return effectivePreference(gender, preference) === 'same' ? (gender as 'male' | 'female') : null;
}

/**
 * Whether someone may be in a game limited to `onlyGender` (null: mixed),
 * by the same rule that decides who is invited: a same-gender game takes only
 * that gender, and a mixed one only people fine with mixed.
 */
export function canJoinGame(
  onlyGender: 'male' | 'female' | null,
  gender: Gender | null,
  preference: GenderPreference | null,
): boolean {
  return onlyGender ? gender === onlyGender : preference !== 'same';
}
