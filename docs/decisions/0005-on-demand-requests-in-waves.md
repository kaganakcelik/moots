# 0005: On-demand requests, invited in waves

**Date:** 2026-10-12. When a request closes and when the group chat starts were replaced by [0009](0009-rolling-group-chat.md). Who is invited was widened by [0008](0008-fallback-to-everyone-when-matches-run-short.md): when matches run short, everyone else is asked whether they would try it.

## Decision

A user asks for people when they want them ("need 2 to hoop tn"). moots invites matching users 5 at a time, 10 minutes apart, until the spots fill or time runs out. No one receives more than 2 invites in 24 hours. Invites are never nudged.

**Update 2026-10-18:** the limit is now 4 invites in 24 hours. Right after launch there were few users, and at 2 the handful who listed an activity ran out of invites quickly, leaving requests unfilled. Watch opt-outs; lowering it again is one setting (`maxInvitesPerDay`).

## Why

- Asking in the moment is the product's core promise.
- A request for 2 should not text 30 people. Waves ask the fewest people needed.
- The number can be blocked by anyone. Unwanted texts are the fastest way to lose reach, so invites are capped and unanswered invites are left alone.

## Rejected

- **Scheduled sessions only** ("Greg, Tuesdays 7pm"). Batches demand well with few users, but is a different product. Kept on the roadmap as a complement.
- **Invite everyone at once.** Fills fastest, burns goodwill fastest.

## Cost

With few users, on-demand requests often will not fill. The code handles that honestly (partial groups, a plain "no takers"), but density is the main product risk. See known issues.
