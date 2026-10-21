# 0012: The team can restrict a user; nothing else can

**Date:** 2026-10-21. Reverses "Banning or pausing repeat offenders: not yet" in [0010](0010-content-checks-and-off-list-activities.md).

## Decision

The team can restrict a user for 1 to 365 days, or until lifted, from the user's dashboard page or `POST /admin/users/:id/restrict`. Only those admin endpoints can set or lift it. There is no AI tool for it and the prompt does not mention it.

While restricted:

- Their texts get one reply, "your moots account is paused right now.", and then silence. No AI runs for them, so no Claude cost and nothing to argue with. STOP still works.
- They are never invited, `createRequest` refuses them, and nudges to them are skipped.

Restricting calls off every upcoming game they organized (anyone who joined is told, as with any cancel) and closes their unanswered invites. Games they joined as a player are left alone.

It ends by itself at `restricted_until`; every check compares against the current time. They are not texted when it ends.

## Why

One user repeatedly tried offensive names and sexual "plans". The content checks stopped each one, but every attempt cost AI calls, created flags, and his upcoming plans still went out under the names that got through. Opting someone out was no answer: texting again opts them back in.

## Rejected

- **Letting the AI restrict people.** A model can be talked into acting on someone, and a wrong restriction removes a real student. A person decides.
- **Automatic restriction after N flags.** Flags include false positives (the check is told to allow when unsure the other way, but names and places still misfire). Revisit with more users.
- **Telling them the end date.** A vague message gives nothing to plan around or argue with.
- **Pulling them out of games they joined.** The other players made plans with them; the team can still cancel a game by hand.
