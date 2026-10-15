# 0009: The group chat starts at the first yes and grows until the start

**Date:** 2026-10-15. Replaces how a request closes under [0005](0005-on-demand-requests-in-waves.md); waves, the daily invite limit and invite wording are unchanged.

## Decision

- A request stays open until its start time (or at least 20 minutes for a "right now" request), not 15 minutes after the last wave.
- The group chat is created at the first yes, with the requester and that person.
- Each later yes is added to the same chat, and moots posts one line naming them and repeating the plan ("alex is in: hoops at greg, 7pm tonight. 1 spot left, still asking around."). The line that fills it ends "that's everyone, have fun."
- While spots are open, waves keep going. When everyone who can be asked has been, the requester is told once and moots looks again every hour.
- A request closes when its last spot is taken (`filled`) or at its start time (`partial` or `unfilled`).
- moots speaks in the chat only for the intro, join lines and a called-off notice.

## Why

- Under 0005 a request often closed within an hour of being made, hours before the game. Late yeses were turned away and requesters were told "no takers" while people were still deciding.
- People who said yes had nothing to show for it until the group filled. A chat at the first yes lets them talk right away.
- Someone added to an iMessage group cannot see earlier messages, so a join line that repeats the plan is the only way they see it.

## Rejected

- **Create the chat only when full, or at the deadline.** That's what this replaces.
- **Add people silently.** iMessage's own "added Alex" line gives a newcomer no details.
- **Keep inviting after the requester is told everyone was asked, every 10 minutes.** Hourly is enough to catch new signups and daily limits resetting, without filling the jobs table.

## Cost

- More moots messages in group chats than "silent after the intro".
- Group membership changes need Photon Business. On the free plan they are simulated with one-to-one texts.
- Two people plus moots' number is the smallest group. Whether Photon allows it is unconfirmed (see [photon.md](../photon.md#to-confirm)).
