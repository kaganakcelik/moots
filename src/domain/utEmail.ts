/**
 * The rule for what counts as a UT Austin email address.
 *
 * Accepted: the domain is exactly `utexas.edu` or ends in `.utexas.edu`
 * (my.utexas.edu, eid.utexas.edu, cs.utexas.edu, ...).
 *
 * This is decided by code, never by the AI, because it is the gate that keeps
 * non-students out. Note that a UT address does not prove someone is a current
 * student: faculty, staff and some alumni have them too. See docs/known-issues.md.
 */

export type UtEmailResult =
  { ok: true; email: string } | { ok: false; reason: 'no_email' | 'not_ut' };

// Deliberately simple: finds something shaped like an address inside a longer
// message ("its jane@utexas.edu thanks"). Real validation is the emailed link.
const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;

/**
 * Finds an email address in free text and checks it against the UT rule.
 * The returned address is lowercased so one mailbox cannot back two accounts.
 */
export function parseUtEmail(input: string): UtEmailResult {
  const match = EMAIL_PATTERN.exec(input.trim());
  if (!match) return { ok: false, reason: 'no_email' };

  const email = match[0].toLowerCase().replace(/\.+$/, '');
  const domain = email.slice(email.lastIndexOf('@') + 1);

  // The leading dot matters: "fakeutexas.edu" ends in "utexas.edu" but is not UT.
  const isUt = domain === 'utexas.edu' || domain.endsWith('.utexas.edu');
  return isUt ? { ok: true, email } : { ok: false, reason: 'not_ut' };
}
