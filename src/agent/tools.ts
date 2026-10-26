/**
 * The tools the AI can call: the complete list of things it is able to do.
 *
 * This file is the contract between the AI and the application. It names each
 * tool, describes it for the model, and defines its input with a schema. The
 * model adapter turns these into the provider's tool format; the application
 * (`app/tools.ts`) validates input against the same schemas before acting.
 *
 * Note what is absent: there is no tool for texting another user. The AI can
 * file a request, and code decides who is invited and sends those texts.
 */
import { z } from 'zod';
import { ACTIVITY_IDS, INTEREST_CATEGORY_IDS } from '../domain/activities.js';
import { GENDER_PREFERENCES, GENDERS } from '../domain/gender.js';

export const TOOLS = {
  set_name: {
    description:
      "Save the user's first name. Call as soon as they tell you their name during onboarding.",
    input: z.object({ first_name: z.string().describe('First name only, as they gave it.') }),
  },
  submit_email: {
    description:
      'Submit the UT email address the user gave. Code checks it is a utexas.edu address and emails them a verification link. Also use this when they give a different address to replace an earlier one.',
    input: z.object({ email: z.string().describe('The address exactly as the user typed it.') }),
  },
  resend_verification: {
    description:
      'Email a fresh verification link to the address already on file. Use when the user says they did not get the email or the link expired.',
    input: z.object({}),
  },
  set_gender: {
    description:
      'Save their gender and, for male or female, whether they want to do stuff with just their own gender or anyone ("girl", "just girls", "guy, anyone", "rather not say"). Also for changing it later ("actually just girls"). When answering the preference question, pass the gender already in their profile. Other and rather not say are always anyone and are not asked. It is never shown to anyone; it only decides who is invited.',
    input: z.object({
      gender: z.enum(GENDERS).describe('undisclosed for "rather not say".'),
      preference: z
        .enum(GENDER_PREFERENCES)
        .nullable()
        .describe(
          'For male or female: same for "just guys" / "just girls", any for "anyone". Null if they have not said yet; code then asks.',
        ),
    }),
  },
  set_interests: {
    description:
      'Save what the user is into, as broad categories. This replaces their whole list, so when adding include the ones they already have. sports: any sport, the gym, running, hiking ("hoops", "i lift"). hanging_out: food, coffee, board games, chess, video games, poker, watching games, live music, just chilling. studying: studying together. For "idk", "anything" or "everything", pick sports, hanging_out and studying. Never ask them to be more specific. Put anything that fits none of these into `other`, in their words ("knitting"); that also saves the other category.',
    input: z.object({
      categories: z
        .array(z.enum(INTEREST_CATEGORY_IDS))
        .describe('Broad categories they are into.'),
      other: z
        .array(z.string())
        .describe('Things they named that fit no category, in their words.'),
    }),
  },
  save_request_for_later: {
    description:
      'For someone not signed up yet: keep what they asked for ("need 2 for hoops tonight at 7 at greg"), in their words, so you can pick it up once signup is done instead of forgetting it. Pass an empty string to forget it when they say they no longer want it.',
    input: z.object({ request: z.string() }),
  },
  create_request: {
    description:
      'Start looking for people for something the user wants to do. Only call once you know the activity, how many OTHER people they want, when, and where (a public or shared place); ask one short question for anything missing. Code checks what they typed before anyone sees it, then invites people and starts a group chat at the first yes. The result tells you how many people could be invited, or why nothing was filed.',
    input: z.object({
      activity: z
        .enum([...ACTIVITY_IDS, 'other'])
        .describe(
          'From the list, or "other" only for a specific activity that is not on it under any name.',
        ),
      custom_activity: z
        .string()
        .optional()
        .describe(
          'Required when activity is "other": what it is, as a short phrase that reads after "needs 2 for", e.g. "a jam session", "a pottery class". Leave out otherwise.',
        ),
      people_needed: z
        .number()
        .int()
        .min(1)
        .max(10)
        .describe('How many people besides the user. "need 2 to hoop" -> 2.'),
      starts_at: z
        .string()
        .describe(
          'Start time as ISO 8601 with a UTC offset, e.g. 2026-10-12T19:00:00-05:00. Work it out from the current local time you are given.',
        ),
      location: z.string().describe('Where, as the user said it, e.g. "greg".'),
      event: z
        .string()
        .optional()
        .describe(
          'Only for watching_sports: the specific game, as a short name that reads after "watching the", e.g. "texas vs ou game" or "super bowl". Leave out otherwise.',
        ),
      note: z
        .string()
        .optional()
        .describe(
          "Other specifics the people invited should know, quoted to them as the requester's words: level, what to bring, plans like tailgating first. A few words. Not the game name (that goes in event). No links, prices or contact details.",
        ),
      file_anyway: z
        .boolean()
        .optional()
        .describe(
          'Only after a similar_game_open result, when they said they want their own instead of joining. Leave out otherwise.',
        ),
    }),
  },
  join_game: {
    description:
      "Put the user into someone else's open game, using a request_id from a similar_game_open result or games_offered, once they say they want to join it. Takes a spot if one is left and adds them to that game's group chat. The result says what happened.",
    input: z.object({ request_id: z.string() }),
  },
  cancel_request: {
    description:
      'Call off a game the user organized (role organizer in my_games), whether still looking or already full, any time before it starts. Everyone who said yes is told.',
    input: z.object({ request_id: z.string() }),
  },
  update_request: {
    description:
      'Change the time, place, game name, note or number of people on a game the user organized (role organizer in my_games), keeping it the same game so nobody is invited twice. Pass only what changes. Everyone involved is told the new plan. Not for changing the activity itself; that is a new game (cancel, then create).',
    input: z.object({
      request_id: z.string(),
      starts_at: z
        .string()
        .optional()
        .describe('New start time, ISO 8601 with a UTC offset, if the time changes.'),
      location: z.string().optional().describe('New place, if it changes.'),
      event: z.string().optional().describe('New game name (watching_sports only), if it changes.'),
      note: z.string().optional().describe('New note, if it changes. An empty string removes it.'),
      people_needed: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe('New number of OTHER people, if it changes.'),
    }),
  },
  leave_game: {
    description:
      "Take the user out of a game they said yes to (role player in my_games) when they say they can't make it. Removes them from the group chat, tells the group, and reopens their spot. Not for games they organized; those are cancelled instead.",
    input: z.object({ request_id: z.string() }),
  },
  respond_to_invite: {
    description:
      "Record the user's answer to an invite they received. Use the request_id from their open invites. A yes only gets a spot if one is left; the result says what happened.",
    input: z.object({ request_id: z.string(), accept: z.boolean() }),
  },
  report_checkin: {
    description:
      'Record whether the user made it to a meetup moots asked them about afterwards. Use the request_id from their pending check-ins.',
    input: z.object({ request_id: z.string(), attended: z.boolean() }),
  },
  update_profile: {
    description:
      'Save profile details: a corrected first name, skill level, the part of campus or town they are usually around, or when they are usually free. Only include fields the user actually told you.',
    input: z.object({
      first_name: z.string().optional(),
      skill_level: z.string().optional(),
      home_area: z.string().optional(),
      availability: z.string().optional(),
    }),
  },
  opt_out: {
    description:
      'Stop all texts to this user. Call when they clearly ask to stop hearing from moots.',
    input: z.object({}),
  },
  flag_for_human: {
    description:
      'Hand something to the moots team: a report about another user, a safety concern, a bug, or anything you cannot handle. Tell the user a person will look at it.',
    input: z.object({
      reason: z.string().describe('A few words, e.g. "report about another user".'),
      detail: z.string().describe('What the user said, with enough context to act on.'),
    }),
  },
} as const;

export type ToolName = keyof typeof TOOLS;

export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOLS, name);
}

/** The validated input type of a tool, e.g. `ToolInput<'create_request'>`. */
export type ToolInput<N extends ToolName> = z.infer<(typeof TOOLS)[N]['input']>;
