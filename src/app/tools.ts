/**
 * Runs the tools the AI asks for.
 *
 * This is the boundary where the AI's intent becomes an action. Every call is
 * validated against the tool's schema, executed by a use case that enforces
 * the real rules, and answered with a plain result the AI reads. Nothing here
 * trusts the AI: a wrong or malicious input gets an error result, never an
 * unchecked write.
 */
import { categoryOf, INTEREST_CATEGORIES } from '../domain/activities.js';
import * as copy from './copy.js';
import { USAGE_EXAMPLE } from './copy.js';
import type { Deps } from './deps.js';
import * as onboarding from './onboarding.js';
import * as requests from './requests.js';
import { isToolName, TOOLS, type ToolInput, type ToolName } from '../agent/tools.js';
import type { User } from '../domain/types.js';
import type { ToolExecutor } from '../ports/services.js';

type Handlers = {
  [N in ToolName]: (deps: Deps, user: User, input: ToolInput<N>) => Promise<unknown>;
};

const handlers: Handlers = {
  async set_name(deps, user, input) {
    const result = await onboarding.setName(deps, user, input.first_name);
    // The gender question is fixed text, one option per line, so it reads
    // the same for everyone; a model left to word it merges the lines.
    if (result.ok && user.onboardingStep === 'awaiting_name') {
      return {
        ...result,
        instruction:
          'Send gender_question below as your whole reply, exactly as written, keeping each option on its own line. Follow-up level 1.',
        gender_question: copy.genderQuestion(result.firstName),
      };
    }
    return result;
  },

  submit_email: (deps, user, input) => onboarding.submitEmail(deps, user, input.email),

  resend_verification: (deps, user) => onboarding.resendVerification(deps, user),

  async set_gender(deps, user, input) {
    const result = await onboarding.setGender(deps, user, input);
    if (result.askPreference && (result.gender === 'male' || result.gender === 'female')) {
      return {
        ...result,
        instruction:
          'Send preference_question below as your whole reply, exactly as written, keeping each option on its own line. Follow-up level 1.',
        preference_question: copy.genderPreferenceQuestion(result.gender),
      };
    }
    return result;
  },

  async set_interests(deps, user, input) {
    const result = await onboarding.setInterests(deps, user, input);
    if (!result.ok || !result.onboardingJustCompleted) return result;
    // Something they asked for during signup is picked up now, instead of the
    // generic usage example that would otherwise bury it.
    const pending = onboarding.freshPendingRequest(deps, user);
    if (pending) {
      return {
        ...result,
        instruction:
          'Onboarding is complete. Before signing up they asked for the request below. Do not send the usage example. In one short text, say they are set and ask whether they still want it, restating it plainly. If they say yes, call create_request (ask for anything missing); if no, call save_request_for_later with an empty string.',
        request_from_signup: pending,
      };
    }
    // Onboarding ends with exactly one usage example, then moots goes quiet.
    return {
      ...result,
      instruction:
        'Onboarding is complete. Send the usage example below as your reply, at follow-up level 0.' +
        (deps.tosUrl ? ' Add the terms link on its own line after it.' : ''),
      usage_example: USAGE_EXAMPLE,
      ...(deps.tosUrl ? { terms_link: deps.tosUrl } : {}),
    };
  },

  save_request_for_later: (deps, user, input) =>
    onboarding.saveRequestForLater(deps, user, input.request),

  async create_request(deps, user, input) {
    const startsAt = new Date(input.starts_at);
    if (Number.isNaN(startsAt.getTime())) return { ok: false, reason: 'invalid_starts_at' };
    const result = await requests.createRequest(deps, user, {
      activity: input.activity,
      customActivity: input.custom_activity ?? null,
      spots: input.people_needed,
      startsAt,
      location: input.location,
      event: input.event ?? null,
      note: input.note ?? null,
      fileAnyway: input.file_anyway ?? false,
    });
    if (!result.ok && result.reason === 'similar_game_open') {
      return {
        ...result,
        instruction:
          "Nothing was filed. Someone already has this going that day. In one short text, offer the first game in games: the organizer's first name, when and where, and ask whether they want to just join that (level 2 if it is today, else 1). If already_invited is true, say they already have an invite to it. If they say yes, call join_game with its request_id. If they want their own anyway, call create_request again with the same details and file_anyway true.",
      };
    }
    // The model skipped this in about half of runs when left to infer it from
    // the counts, so the result says it outright.
    if (result.ok && result.interestedPeople === 0 && result.eligiblePeople > 0) {
      const category = INTEREST_CATEGORIES[categoryOf(input.activity)].label;
      return {
        ...result,
        instruction: `Nobody on moots has picked ${category} yet, so moots is asking people whether they would be down to try it. Say that in your reply, e.g. "nobody's picked ${category} yet, so i'm asking people who might be down".`,
      };
    }
    return result;
  },

  cancel_request: (deps, user, input) => requests.cancelRequest(deps, user, input.request_id),

  async update_request(deps, user, input) {
    let startsAt: Date | undefined;
    if (input.starts_at !== undefined) {
      startsAt = new Date(input.starts_at);
      if (Number.isNaN(startsAt.getTime())) return { ok: false, reason: 'invalid_starts_at' };
    }
    return requests.updateRequest(deps, user, input.request_id, {
      startsAt,
      location: input.location,
      event: input.event,
      note: input.note,
      spots: input.people_needed,
    });
  },

  leave_game: (deps, user, input) => requests.leaveGame(deps, user, input.request_id),

  join_game: (deps, user, input) => requests.joinGame(deps, user, input.request_id),

  respond_to_invite: (deps, user, input) =>
    requests.respondToInvite(deps, user, input.request_id, input.accept),

  report_checkin: (deps, user, input) =>
    requests.answerCheckin(deps, user, input.request_id, input.attended),

  update_profile: (deps, user, input) =>
    onboarding.updateProfile(deps, user, {
      firstName: input.first_name,
      skillLevel: input.skill_level,
      homeArea: input.home_area,
      availability: input.availability,
    }),

  async opt_out(deps, user) {
    await onboarding.optOut(deps, user);
    return { ok: true };
  },

  async flag_for_human(deps, user, input) {
    await deps.store.flags.create({
      userId: user.id,
      reason: input.reason,
      detail: input.detail,
      at: deps.clock.now(),
    });
    return { ok: true };
  },
};

/**
 * Returns the function the agent uses to run tools on behalf of one user.
 *
 * The user is re-read before every call because an earlier tool in the same
 * turn may have changed them (setting a name advances the onboarding step).
 * Failures become error results rather than exceptions so the AI can recover
 * or apologize; the underlying error is logged for us.
 */
export function createToolExecutor(deps: Deps, userId: string): ToolExecutor {
  return async (name, input) => {
    if (!isToolName(name)) return { ok: false, reason: 'unknown_tool' };

    const parsed = TOOLS[name].input.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        reason: 'invalid_input',
        problems: parsed.error.issues.map((i) => i.message),
      };
    }

    const user = await deps.store.users.findById(userId);
    if (!user) return { ok: false, reason: 'unknown_user' };

    try {
      const handler = handlers[name] as (d: Deps, u: User, i: unknown) => Promise<unknown>;
      const result = await handler(deps, user, parsed.data);
      deps.log.info({ userId, tool: name, result }, 'tool executed');
      return result;
    } catch (error) {
      deps.log.error({ userId, tool: name, err: String(error) }, 'tool failed');
      return { ok: false, reason: 'internal_error' };
    }
  };
}
