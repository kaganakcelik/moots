/**
 * Checks text one user typed before it can reach other users: their first
 * name, and a request's activity, location, game name and note.
 *
 * Two layers. A small word and private-place check in code runs first: it is
 * instant and cannot be argued with. Then a separate AI check (the Moderator
 * port) judges meaning, which no word list can. If that check cannot answer,
 * the action is held ("try again in a sec") rather than let unchecked text
 * through. Every block raises a flag so the team sees who is trying.
 */
import { hasBlockedLanguage, hasBlockedName, looksPrivate } from '../domain/contentFilter.js';
import type { User } from '../domain/types.js';
import type { ModerationField } from '../ports/services.js';
import type { Deps } from './deps.js';

export type ScreenResult =
  | { ok: true; matchingInterests: string[] }
  | {
      ok: false;
      reason: 'not_allowed';
      /** Which field: first_name, activity, location, event or note. */
      field: string;
      /** inappropriate, private_place (location only) or not_an_activity (off-list activity only). */
      problem: 'inappropriate' | 'private_place' | 'not_an_activity';
    }
  | { ok: false; reason: 'check_unavailable' };

/**
 * Screens fields that will be shown to other users.
 * @param interestLabels For an off-list activity: typed interests to pick matches from.
 */
export async function screenForOthers(
  deps: Deps,
  user: User,
  fields: ModerationField[],
  interestLabels: string[] = [],
): Promise<ScreenResult> {
  const present = fields.filter((f) => f.value.trim() !== '');

  for (const f of present) {
    const blocked =
      f.field === 'first_name' ? hasBlockedName(f.value) : hasBlockedLanguage(f.value);
    if (blocked) {
      return block(deps, user, f, 'inappropriate', 'blocked word (layer 1)');
    }
  }
  const location = present.find((f) => f.field === 'location');
  if (location && looksPrivate(location.value)) {
    return block(deps, user, location, 'private_place', 'looks like a home (layer 1)');
  }

  let verdict;
  try {
    verdict = await deps.moderator.check({ fields: present, interestLabels });
  } catch (error) {
    deps.log.error({ userId: user.id, err: String(error) }, 'content check unavailable');
    return { ok: false, reason: 'check_unavailable' };
  }
  if (verdict.allowed) return { ok: true, matchingInterests: verdict.matchingInterests };

  const field = present.find((f) => f.field === verdict.field) ?? present[0]!;
  return block(deps, user, field, verdict.problem, verdict.reason);
}

async function block(
  deps: Deps,
  user: User,
  field: ModerationField,
  problem: 'inappropriate' | 'private_place' | 'not_an_activity',
  why: string,
): Promise<ScreenResult> {
  // Vague activities are an ordinary miss, not something the team needs to see.
  if (problem !== 'not_an_activity') {
    await deps.store.flags.create({
      userId: user.id,
      reason: problem === 'private_place' ? 'private location blocked' : 'content blocked',
      detail: `${field.field}: "${field.value}"\n${why}`,
      at: deps.clock.now(),
    });
  }
  return { ok: false, reason: 'not_allowed', field: field.field, problem };
}
