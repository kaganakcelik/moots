/**
 * Cleans the free text a requester adds that other users will read: the
 * event name ("texas vs ou game") and the note ("bring a racket").
 *
 * Both are one user's words texted to other users, so code decides what
 * can get through rather than trusting the AI to keep it clean: one short
 * line, with no links, phone numbers or email addresses. That keeps invites
 * from carrying "venmo me" or "text me at" asks to people who never chose to
 * talk to the requester.
 */

const URL_PATTERN =
  /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|io|co|me|ly|gg|app|edu)\b\S*/gi;
const EMAIL_PATTERN = /\S+@\S+\.\S+/g;
/** Seven or more digits, allowing the usual separators: a phone number, not a score or a time. */
const PHONE_PATTERN = /\+?\d[\d\s().-]{5,}\d/g;

/**
 * Returns the text as it may be shown to other users, or null if nothing
 * worth showing is left.
 * @param maxChars Longer text is cut at a word boundary.
 */
export function cleanRequestText(raw: string | null | undefined, maxChars: number): string | null {
  if (!raw) return null;
  let note = raw
    .replace(EMAIL_PATTERN, ' ')
    .replace(URL_PATTERN, ' ')
    .replace(PHONE_PATTERN, ' ')
    // A note is shown inside quotes, so its own double quotes become single ones.
    .replace(/["“”]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-–—:,.;\s]+|[-–—:,;\s]+$/g, '');

  if (note.length > maxChars) {
    const cut = note.slice(0, maxChars + 1);
    const lastSpace = cut.lastIndexOf(' ');
    note = (lastSpace > maxChars / 2 ? cut.slice(0, lastSpace) : note.slice(0, maxChars)).trim();
  }
  return /[a-z0-9]/i.test(note) ? note : null;
}
