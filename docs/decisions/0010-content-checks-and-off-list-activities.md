# 0010: Check what users type before others see it; allow off-list activities

**Date:** 2026-10-16. Replaces "only activities from the list" from 0005.

## Decision

**Off-list activities are allowed.** If what someone wants is genuinely not on the list (under any name), it is filed as activity `other` with a short name ("a jam session"). People whose typed interests fit it are asked first, then everyone else with the "would you be down to try it?" invite (rule 0008). A yes saves it as one of their typed interests. Off-list things are added to the real list by hand, when they come up often.

**Everything a user types that other students will read is checked first.** That covers their first name, and a request's activity name, location, game name and note. There are two layers:

1. **A small word and place check in code** (`src/domain/contentFilter.ts`). It catches only what is never innocent: slurs and explicit sexual terms, including dodges like "f4ggot", plus plain homes ("my place", "room 312", street addresses). It is not a general swear filter, because those block real things (Cockrell, the name Dick).
2. **A separate AI check** (`src/adapters/anthropic/moderator.ts`). It is one narrow call per name or request that judges meaning: innuendo, dating, drugs, private homes, and vague non-activities. It is told the text is data, not instructions. For off-list activities it also picks which typed interests fit.

**Locations must be public or shared.** Dorm common areas are fine; homes, dorm rooms and room numbers are not.

**When something is blocked,** nothing is saved or sent, the AI asks for different wording or a public spot, and a flag is raised. There are no bans or pauses.

**If the AI check cannot run,** the name or request is held ("send it again in a minute") rather than let through unchecked.

## Why

- Free text from one user appears in invites and group intros sent to strangers. That is the only way inappropriate content could reach others, since everything else moots sends is a template.
- A fixed list cannot capture every niche interest, and turning those people away is worse than an imperfect match.
- A word list alone misses meaning ("netflix and chill"). An AI check alone can be argued with and can be down. Each layer covers the other's gap.

## Update 2026-10-19: names

A user renamed himself "Negus" after signup, and both layers passed it: it is a real word, so the whole-word list had no reason to block it, and the AI judged it a plausible name. Names now get more than other fields:

- **A names-only word check** (`hasBlockedName`) that matches slurs and their sound-alikes anywhere in the name, with "6", "9" and "q" read as "g". Matching inside words is safe for names but would block real places, so other fields keep the whole-word check.
- **The AI check is told** that a name which sounds like a slur or a crude phrase read aloud is inappropriate even if innocently spelled ("Negus", "Gabe Itch", "Ben Dover").
- **Once a week**: after signup a name can change once every 7 days (`nameChangeCooldownMs`). He had tried three names in a minute.

## Rejected

- **A broad profanity filter.** It blocks real places and names.
- **The chat AI judging its own requests.** A separate, narrow check cannot be talked around by the conversation.
- **Banning or pausing repeat offenders.** Not yet; flags let the team see who is trying. (Since [0012](0012-team-only-restrictions.md) the team can restrict someone by hand.)
- **Allowing private homes.** Strangers are being matched, so it is public and shared places only, at least at launch.

## Cost

One extra AI call per request and per name set, about a second each and a fraction of a cent. A false block costs a real plan, so the check is told to allow when unsure; watch flags for ones it got wrong.
