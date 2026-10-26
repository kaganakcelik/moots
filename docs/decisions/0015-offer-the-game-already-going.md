# 0015: Offer the game already going before filing a second one

**Date:** 2026-10-26.

## Decision

When someone asks for an activity that someone else already has going the same day, moots offers to put them in that game instead of filing their own:

> **Jo:** need 2 for hoops tonight at 9 at the rec
> **moots:** sam already has hoops going at greg at 7 tonight, want to just join that?

- **What counts as the same.** The same activity, on the same local calendar day. Time, place, size and note do not matter. Off-list activities must have the same name, ignoring case ("a jam session").
- **Which games.** Only ones they could join right now: open, not started, with spots left, not their own or one they are already in, organized by someone moots still texts, and allowed by the gender rule (decision 0014). Earliest filed first, up to 3 (`similarGamesOffered`). The person who asked first keeps their game; the second asker is pointed to it.
- **Nothing is filed** while the offer stands. `create_request` returns `similar_game_open` with the games. The offered ids are saved on the user (`offered_game_ids`) for an hour (`offeredGamesTtlMs`), because the offer lives in one turn's tool result and the "yeah" arrives on the next turn. The AI sees them as `games_offered`.
- **Yes** calls `join_game`, which takes a spot through the same path as a yes to an invite: spot check under a row lock, the group chat created or grown by the `group` job, the join line. An unverified user's join is held until they verify, like a held yes (decision 0011). An invite they already hold to that game is just answered yes.
- **No** ("i want my own", "7 is too early") calls `create_request` again with `file_anyway`, which skips the check.
- A join is recorded as an invite row with `self_joined` true. It is not counted against the daily invite limit, since nobody was asked.

## Why

Two people asking for hoops the same evening was producing two half-empty games, each inviting the same people. One game that fills is worth more than two that do not: the product only works if matched people show up, and a full game shows up more reliably.

## Rejected

- **Ignoring the day.** Offering Saturday's game to someone who wants hoops tonight is noise. Same day only.
- **Matching on time and place too.** Most asks are flexible by a couple of hours or a few blocks; the person can still say no.
- **Merging requests automatically.** The second person may genuinely want their own time or place; asking costs one text.
- **An AI check for similar off-list names** ("jamming" vs "a jam session"). Not worth a model call yet.
