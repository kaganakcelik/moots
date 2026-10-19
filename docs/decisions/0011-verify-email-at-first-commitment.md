# 0011: Verify the UT email at the first request or yes, not at signup

**Date:** 2026-10-19. Changes when verification happens under [0004](0004-email-link-with-confirm-button.md); how it works (emailed link, confirm button) is unchanged.

## Decision

Signup is name, then interests, then the usage example. No email.

The UT email is asked for the first time someone files a request or says yes to an invite. `createRequest` and `respondToInvite` return `verify_first` for an unverified user. What they tried is held on their record (`users.held_action`): a request after it has passed every content check, or a yes without taking a spot. The moment they press the button in the email, code carries it out through the same use cases, so every rule is checked again, and texts them how it went: "verified. asking around now for…", "verified, you're in. adding you to the group chat now.", or that the game filled or the plan no longer works.

Unverified people who finished signup are in the matching pool and receive invites. Saying no never needs verification.

People who had stopped at the old email steps were moved to `active` with no interests, so they can be invited straight away. People with no interests get the plain invite rather than "it's not on your list", and the AI asks once what they are into when they next text.

## Why

- In the first days after launch, 15 of about 45 signups stopped at the email or link step. Verification was the biggest drop-off after the first text.
- Verification protects other students, not the person signing up. It matters at the point someone asks others to plan around them or joins a group chat where phone numbers are visible. Before that, an unverified signup harms nobody.
- Holding the action means the person never has to repeat themselves, and asking at the moment they want something gives them a reason to finish.

## Rejected

- **Inviting only verified people.** Keeps strangers from seeing plans, but leaves new signups with nothing until they ask for something themselves. Invites show the requester's first name, the activity, place and time; the group chat, where numbers are shared, stays verified-only.
- **Reserving a spot for a held yes.** An unverified person could block a verified one indefinitely. Verification takes about a minute, so the risk of losing the spot is small and is stated plainly when it happens.
- **Texting the moved users to ask for interests.** They had just had two unanswered reminders. A real invite is a better reason to reply.

## Cost

A yes can lose its spot during the minute it takes to verify. Some unverified, possibly non-student, numbers see invite details. Watch flags and opt-outs.
