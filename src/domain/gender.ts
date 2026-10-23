/**
 * Gender and who someone wants to meet up with.
 *
 * Asked once at signup in a single poll. It is never shown to anyone; it only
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

/** The signup poll's options and what each one means, in display order. */
export const GENDER_POLL_OPTIONS = [
  { label: 'male, anyone', gender: 'male', preference: 'any' },
  { label: 'male, guys only', gender: 'male', preference: 'same' },
  { label: 'female, anyone', gender: 'female', preference: 'any' },
  { label: 'female, girls only', gender: 'female', preference: 'same' },
  { label: 'other / rather not say', gender: 'undisclosed', preference: 'any' },
] as const satisfies readonly { label: string; gender: Gender; preference: GenderPreference }[];

/** What a gender poll option means, by its label, if it is one. */
export function genderOption(
  label: string,
): { gender: Gender; preference: GenderPreference } | null {
  const wanted = label.trim().toLowerCase();
  const option = GENDER_POLL_OPTIONS.find((o) => o.label === wanted);
  return option ? { gender: option.gender, preference: option.preference } : null;
}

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
