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
import { casualName, shortListText, type ActivityId } from '../domain/activities.js';

/** Sent when the verification link is confirmed; moves the user to the interests step. */
export function interestsQuestion(firstName: string | null): string {
  const hello = firstName ? `verified, ${firstName.toLowerCase()}.` : 'verified.';
  return `${hello} what are you down for? ${shortListText()}, or anything else`;
}

/** The one usage example that ends onboarding. Handed to the AI to send. */
export const USAGE_EXAMPLE =
  'you\'re set. whenever you want to do something, just text me, like "need 2 people to hoop at greg tonight." i\'ll find people and start a group chat.';

export interface InviteDetails {
  requesterFirstName: string;
  activity: ActivityId;
  spots: number;
  when: string;
  location: string;
}

const SHARES_NUMBER = "(if yes i'll put you in a group chat, so they'll see your number)";

/** The one-to-one text asking someone who listed the activity to join a request. */
export function invite(d: InviteDetails): string {
  const need = d.spots === 1 ? '1 more' : `${d.spots}`;
  return `${d.requesterFirstName} needs ${need} for ${casualName(d.activity)} at ${d.location}, ${d.when}. you in? ${SHARES_NUMBER}`;
}

/**
 * The invite for someone who did not list the activity, sent once people who
 * did run short. It says so, because an unexplained invite for a sport they
 * never mentioned reads like spam. A yes adds the activity to their interests.
 */
export function inviteToTry(d: InviteDetails): string {
  const need = d.spots === 1 ? '1 more' : `${d.spots}`;
  return `${d.requesterFirstName} needs ${need} for ${casualName(d.activity)} at ${d.location}, ${d.when}. it's not on your list, but would you be down to try it? ${SHARES_NUMBER}`;
}

/**
 * The opening message of a group chat. Must stay plain text: Apple holds back
 * links in a new conversation's first message, and it looks automated.
 */
export function groupIntro(names: string[], activity: ActivityId, when: string, location: string) {
  return `moots here. ${joinNames(names)}: ${casualName(activity)} at ${location}, ${when}. have fun, i'll stay out of the way.`;
}

/** Tells the requester someone took a spot while others are still open. */
export function progress(joinerFirstName: string, spotsLeft: number, activity: ActivityId) {
  return `${joinerFirstName.toLowerCase()}'s in for ${casualName(activity)}. ${spotsLeft} more to go.`;
}

/** Tells the requester nobody said yes. */
export function unfilled(activity: ActivityId, when: string): string {
  return `no takers for ${casualName(activity)} ${when}, sorry. want me to try another time?`;
}

/** Tells people who said yes that the requester called it off. */
export function cancelled(requesterFirstName: string, activity: ActivityId, when: string): string {
  return `heads up, ${requesterFirstName.toLowerCase()} called off ${casualName(activity)} ${when}.`;
}

/** Asked after the meetup time. The answers are the show-up rate. */
export function checkin(activity: ActivityId, location: string): string {
  return `did ${casualName(activity)} at ${location} end up happening? did you make it?`;
}

export const OPTED_OUT = "done, you won't hear from me again. text me anytime to come back.";

export const OPTED_BACK_IN = 'welcome back.';

/** Sent when the AI or one of its tools fails, so the user is never left with silence. */
export const SOMETHING_BROKE = 'my bad, something broke on my end. try that again in a sec?';

/** "sam", "sam and alex", "sam, alex and jo". */
export function joinNames(names: string[]): string {
  const lower = names.map((n) => n.toLowerCase());
  if (lower.length <= 1) return lower[0] ?? '';
  return `${lower.slice(0, -1).join(', ')} and ${lower[lower.length - 1]}`;
}
