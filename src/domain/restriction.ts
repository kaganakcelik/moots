/**
 * Whether the team has restricted a user right now.
 *
 * A restriction ends by itself at `restrictedUntil`: every check compares
 * against the current time, so nothing has to run to lift it.
 */
import type { User } from './types.js';

/** True while a restriction set by the team is in effect. */
export function isRestricted(user: Pick<User, 'restrictedUntil'>, now: Date): boolean {
  return user.restrictedUntil !== null && user.restrictedUntil.getTime() > now.getTime();
}
