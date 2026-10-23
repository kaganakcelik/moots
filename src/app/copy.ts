/**
 * Every fixed text moots sends that is not written by the AI.
 *
 * Invites, group intros and system notices are templates rather than AI
 * output because they go to people who did not start the conversation, and
 * their wording carries rules: an invite must name the requester by first
 * name only and must say that joining shares phone numbers.
 *
 * Keeping all copy in one file means the product's voice can be edited
 * without touching logic. Voice: lowercase, short, like a friend texting.
 */
// Sent when the verification button is pressed. Email is asked for the first
// time someone files a request or says yes, so the text says how that went.

/** Verified with nothing waiting. */
export const VERIFIED = "verified, you're all set.";

/** Verified, and their held yes got them a spot. The group chat join follows. */
export const VERIFIED_JOINING = "verified, you're in. adding you to the group chat now.";

/** Verified, but the game they said yes to filled, started or was called off meanwhile. */
export const VERIFIED_GAME_GONE =
  "verified, but that game filled up before you got in. i'll hit you up next time.";

/** Verified, but their held request no longer works (the time passed, say). */
export const VERIFIED_REQUEST_FAILED =
  "verified. your plan couldn't go out as it was, so send it to me again and i'll get it going.";

/** Verified and their request filed, but nobody can be asked right now. */
export const VERIFIED_NOBODY_AROUND =
  "verified. i filed your plan, but nobody's free to ask for it right now. try a different time?";

/** Verified and their held request filed. */
export function verifiedAskingAround(
  what: string,
  location: string,
  when: string,
  invitesHeldUntil: string | null,
): string {
  const start = invitesHeldUntil
    ? `i'll start asking around at ${invitesHeldUntil}`
    : 'asking around now';
  return `verified. ${start} for ${what} at ${location}, ${when}.`;
}

/**
 * Asked right after someone gives their name. Each option on its own line;
 * the AI sends this text as written. Never shown to anyone else.
 */
export function genderQuestion(firstName: string): string {
  return `nice to meet you ${firstName.toLowerCase()}. text me your gender:\n- male\n- female\n- other\n- rather not say`;
}

/** Asked only of people who said male or female. */
export function genderPreferenceQuestion(gender: 'male' | 'female'): string {
  return `would you rather do stuff with:\n- just ${gender === 'male' ? 'guys' : 'girls'}\n- anyone`;
}

/** The interests poll, sent once the gender questions are answered. */
export const POLL_TITLE = 'what are you down for?';

/** Sent after the poll settles when they picked "other" and have not said what it is. */
export const WHAT_IS_OTHER = "what's the other thing you're into? just text me.";

/** Sent after the poll settles when they asked for something before signing up. */
export function stillWantIt(request: string): string {
  return `you're set. still want me to find people for "${request}"?`;
}

/** The one usage example that ends onboarding. */
export const USAGE_EXAMPLE =
  'you\'re set. whenever you want to do something, just text me, like "need 2 people to hoop at greg tonight." i\'ll find people and start a group chat.';

export interface InviteDetails {
  requesterFirstName: string;
  /** How the activity reads in a text, from `activityPhrase`: "hoops", "watching the texas vs ou game". */
  what: string;
  spots: number;
  when: string;
  location: string;
  /** The requester's note, already cleaned by `cleanRequestNote`. */
  note: string | null;
}

/** The requester's note, quoted as theirs so nobody mistakes it for moots talking. */
function quotedNote(firstName: string, note: string | null): string {
  return note ? ` ${firstName.toLowerCase()} says: "${note}".` : '';
}

const SHARES_NUMBER = "(if yes i'll put you in a group chat, so they'll see your number)";

/** The one-to-one text asking someone who listed the activity to join a request. */
export function invite(d: InviteDetails): string {
  const need = d.spots === 1 ? '1 more' : `${d.spots}`;
  return `${d.requesterFirstName} needs ${need} for ${d.what} at ${d.location}, ${d.when}.${quotedNote(d.requesterFirstName, d.note)} you in? ${SHARES_NUMBER}`;
}

/**
 * The invite for someone who did not list the activity, sent once people who
 * did run short. It says so, because an unexplained invite for a sport they
 * never mentioned reads like spam. A yes adds the activity to their interests.
 */
export function inviteToTry(d: InviteDetails): string {
  const need = d.spots === 1 ? '1 more' : `${d.spots}`;
  return `${d.requesterFirstName} needs ${need} for ${d.what} at ${d.location}, ${d.when}.${quotedNote(d.requesterFirstName, d.note)} it's not on your list, but would you be down to try it? ${SHARES_NUMBER}`;
}

/**
 * The opening message of a group chat. Must stay plain text: Apple holds back
 * links in a new conversation's first message, and it looks automated.
 */
export function groupIntro(
  names: string[],
  what: string,
  when: string,
  location: string,
  requester: { firstName: string; note: string | null },
) {
  return `moots here. ${joinNames(names)}: ${what} at ${location}, ${when}.${quotedNote(requester.firstName, requester.note)} have fun, i'll stay out of the way.`;
}

/**
 * Posted in the group chat when someone is added. Someone added to an iMessage
 * group cannot see earlier messages, so the line repeats the plan for them.
 */
export function joined(
  joinerFirstName: string,
  what: string,
  location: string,
  when: string,
  spotsLeft: number,
): string {
  const plan = `${joinerFirstName.toLowerCase()} is in: ${what} at ${location}, ${when}.`;
  if (spotsLeft <= 0) return `${plan} that's everyone, have fun.`;
  const left = spotsLeft === 1 ? '1 spot left' : `${spotsLeft} spots left`;
  return `${plan} ${left}, still asking around.`;
}

/** Posted in the group chat when the organizer changes the plan. The full plan, not a diff. */
export function updatedPlan(
  requesterFirstName: string,
  what: string,
  location: string,
  when: string,
  note: string | null,
): string {
  return `update from ${requesterFirstName.toLowerCase()}: ${what} at ${location}, ${when}.${quotedNote(requesterFirstName, note)}`;
}

/** Sent to someone who has not answered their invite yet, so a yes is for the right plan. */
export function updatedInvite(
  requesterFirstName: string,
  what: string,
  location: string,
  when: string,
  note: string | null,
): string {
  return `${updatedPlan(requesterFirstName, what, location, when, note)} you in? ${SHARES_NUMBER}`;
}

/** Posted in the group chat when someone who was in drops out. */
export function leftGame(firstName: string, spotsOpen: number): string {
  const open =
    spotsOpen === 1 ? "there's 1 spot open again" : `there are ${spotsOpen} spots open again`;
  return `${firstName.toLowerCase()} can't make it anymore, so ${open}. asking around.`;
}

/**
 * Tells the requester, once, that everyone moots can ask right now has been
 * asked. The request stays open until it starts, and moots keeps looking.
 */
export function allAsked(what: string, joinedCount: number, until: string): string {
  const sofar = joinedCount === 0 ? 'nobody is in yet' : `${joinedCount} in so far`;
  return `asked everyone who's around for ${what}, ${sofar}. i'll keep looking till ${until}.`;
}

/** Tells the requester nobody said yes. */
export function unfilled(what: string, when: string): string {
  return `no takers for ${what} ${when}, sorry. want me to try another time?`;
}

/** Tells people who said yes that the requester called it off. */
export function cancelled(requesterFirstName: string, what: string, when: string): string {
  return `heads up, ${requesterFirstName.toLowerCase()} called off ${what} ${when}.`;
}

/** Asked after the meetup time. The answers are the show-up rate. */
export function checkin(what: string, location: string): string {
  return `did ${what} at ${location} end up happening? did you make it?`;
}

export const OPTED_OUT = "done, you won't hear from me again. text me anytime to come back.";

export const OPTED_BACK_IN = 'welcome back.';

/** Sent once when someone passes the per-person text limit; after it, silence until it resets. */
export const SLOW_DOWN = "slow down a sec, that's a lot of texts. try me again in a bit.";

/**
 * Sent once when a restricted user texts; after it, silence until it ends.
 * Deliberately vague: no end date to plan around and no reason to argue with.
 */
export const RESTRICTED = 'your moots account is paused right now.';

/** Sent when the AI or one of its tools fails, so the user is never left with silence. */
export const SOMETHING_BROKE = 'my bad, something broke on my end. try that again in a sec?';

/** "sam", "sam and alex", "sam, alex and jo". */
export function joinNames(names: string[]): string {
  const lower = names.map((n) => n.toLowerCase());
  if (lower.length <= 1) return lower[0] ?? '';
  return `${lower.slice(0, -1).join(', ')} and ${lower[lower.length - 1]}`;
}
