/**
 * What the admin dashboard shows: users, one user's conversation, requests,
 * the live feed of texts and open flags.
 *
 * Read-only on purpose. Nothing here changes data or sends a text, so the
 * dashboard can be opened freely without affecting anyone. The HTML lives in
 * `http/dashboardPages.ts`; this file only gathers the data.
 */
import type { OnboardingStep, User } from '../domain/types.js';
import type {
  AdminMessageRow,
  AdminRequestRow,
  AdminUserRow,
  Flag,
  InviteWithRequest,
  Metrics,
} from '../ports/store.js';
import type { Deps } from './deps.js';

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  'awaiting_name',
  'awaiting_gender',
  'awaiting_gender_preference',
  'awaiting_interests',
  'active',
];

/** True if `value` is a signup step, for validating a filter from a URL. */
export function isOnboardingStep(value: string): value is OnboardingStep {
  return (ONBOARDING_STEPS as readonly string[]).includes(value);
}

export interface Overview {
  metrics: Metrics;
  usersByStep: Record<OnboardingStep, number>;
  recent: AdminMessageRow[];
}

/** Headline numbers and the last few texts, for the dashboard's front page. */
export async function getOverview(deps: Deps): Promise<Overview> {
  const [metrics, users, recent] = await Promise.all([
    deps.store.metrics(),
    deps.store.admin.listUsers({ step: null, limit: deps.settings.dashboardUserLimit }),
    deps.store.admin.recentMessages(10),
  ]);
  const usersByStep = Object.fromEntries(ONBOARDING_STEPS.map((s) => [s, 0])) as Record<
    OnboardingStep,
    number
  >;
  for (const row of users) usersByStep[row.user.onboardingStep]++;
  return { metrics, usersByStep, recent };
}

/** Every user, newest first, optionally only those at one signup step. */
export function listUsers(deps: Deps, step: OnboardingStep | null): Promise<AdminUserRow[]> {
  return deps.store.admin.listUsers({ step, limit: deps.settings.dashboardUserLimit });
}

export interface UserDetail {
  user: User;
  interests: { categories: string[]; other: string[] };
  messages: Awaited<ReturnType<Deps['store']['messages']['recent']>>;
  organized: AdminRequestRow[];
  invites: InviteWithRequest[];
  flags: Flag[];
}

/** One person's profile, full conversation, requests, invites and open flags. */
export async function getUserDetail(deps: Deps, userId: string): Promise<UserDetail | null> {
  const user = await deps.store.users.findById(userId);
  if (!user) return null;
  const { store, settings } = deps;
  const [interests, messages, organized, invites, flags] = await Promise.all([
    store.users.getInterests(user.id),
    store.messages.recent(user.id, settings.dashboardConversationLimit),
    store.admin.listRequests({ closedSince: new Date(0), requesterId: user.id, limit: 50 }),
    store.admin.listInvitesForUser(user.id, 50),
    store.flags.listOpen(),
  ]);
  return {
    user,
    interests,
    messages,
    organized,
    invites,
    flags: flags.filter((f) => f.userId === user.id),
  };
}

/** Open requests, then ones that started or closed in the last two days. */
export function listRequests(deps: Deps): Promise<AdminRequestRow[]> {
  const closedSince = new Date(
    deps.clock.now().getTime() - deps.settings.dashboardClosedRequestsMs,
  );
  return deps.store.admin.listRequests({ closedSince, requesterId: null, limit: 200 });
}

/** The newest texts across everyone, newest first. */
export function recentMessages(deps: Deps): Promise<AdminMessageRow[]> {
  return deps.store.admin.recentMessages(deps.settings.dashboardFeedLimit);
}

export interface FlagGroup {
  userId: string | null;
  firstName: string | null;
  phone: string | null;
  flags: Flag[];
}

/**
 * Open flags grouped by person. The AI often files several flags about the
 * same problem, one per text, so grouping shows how many issues there really are.
 */
export async function listFlagGroups(deps: Deps): Promise<FlagGroup[]> {
  const flags = await deps.store.flags.listOpen();
  const groups = new Map<string | null, Flag[]>();
  for (const flag of flags) groups.set(flag.userId, [...(groups.get(flag.userId) ?? []), flag]);
  return Promise.all(
    [...groups].map(async ([userId, list]) => {
      const user = userId ? await deps.store.users.findById(userId) : null;
      return {
        userId,
        firstName: user?.firstName ?? null,
        phone: user?.phone ?? null,
        flags: list,
      };
    }),
  );
}
