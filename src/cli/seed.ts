/**
 * Creates a fully onboarded user by running the real onboarding use cases.
 *
 * Shared by the simulator (to populate a crowd to match against) and the
 * tests. Going through the use cases rather than writing rows directly means
 * a seeded user is indistinguishable from one who signed up by text.
 */
import type { FakeEmail } from '../adapters/fakes/index.js';
import type { Deps } from '../app/deps.js';
import { conversationLock, JOB_KINDS } from '../app/jobs.js';
import { confirmVerification, setInterests, submitEmail } from '../app/onboarding.js';
import { type ActivityId, categoryOf } from '../domain/activities.js';
import type { Gender, GenderPreference } from '../domain/gender.js';
import type { User } from '../domain/types.js';

export interface SeedUser {
  phone: string;
  firstName: string;
  /** A utexas.edu address unique to this user. */
  email: string;
  activities: ActivityId[];
  /** Left unset, they count as not asked: fine with mixed games. */
  gender?: { gender: Gender; preference: GenderPreference };
}

export async function seedOnboardedUser(
  deps: Deps,
  email: FakeEmail,
  seed: SeedUser,
): Promise<User> {
  const { store, clock } = deps;
  const reload = async (id: string) => {
    const user = await store.users.findById(id);
    if (!user) throw new Error('seeded user disappeared');
    return user;
  };

  const { user } = await store.users.findOrCreateByPhone(seed.phone, clock.now());
  // Seeded names are ours, not typed by a user, so they skip the content check
  // (which would otherwise make an AI call per seeded person).
  await store.users.update(user.id, {
    firstName: seed.firstName,
    onboardingStep: 'awaiting_interests',
    ...(seed.gender
      ? { gender: seed.gender.gender, genderPreference: seed.gender.preference }
      : {}),
  });

  const submitted = await submitEmail(deps, await reload(user.id), seed.email);
  if (!submitted.ok) throw new Error(`seed email rejected: ${submitted.reason}`);
  const token = email.lastTokenFor(seed.email);
  if (!token) throw new Error('seed verification link was not sent');
  await confirmVerification(deps, token);

  await setInterests(deps, await reload(user.id), {
    categories: seed.activities.map(categoryOf),
    other: [],
  });
  // Nothing a seeded user is sent should leave a nudge waiting.
  await store.jobs.cancel(JOB_KINDS.nudge, conversationLock(seed.phone), clock.now());
  return reload(user.id);
}
