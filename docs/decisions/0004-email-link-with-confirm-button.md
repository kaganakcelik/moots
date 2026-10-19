# 0004: Email verification by link, with a confirm button

**Date:** 2026-10-12. When verification happens changed in [0011](0011-verify-email-at-first-commitment.md): at the first request or yes, not during signup.

## Decision

To verify a UT address, moots emails a link. The link opens a page with a single button, and pressing the button verifies. Opening the link alone does nothing.

When the button is pressed, moots texts the user unprompted. (Since 0011, that text says how their held request or yes went.)

## Why

- A 6-digit code makes the user switch apps, memorize or copy digits, and type them back. A link is one tap.
- University mail systems automatically open links in incoming email to scan them. If opening the link verified, the scanner would verify it, and anyone could claim an address they do not control. Scanners load pages but do not submit forms.

## Rejected

- **6-digit code texted back.** More friction.
- **Link that verifies on open.** Defeated by link scanners.
- **UT single sign-on.** Proves student status, but needs university approval.

## Cost

One extra tap, and the server has to serve two small web pages: the only thing a user sees outside iMessage.
