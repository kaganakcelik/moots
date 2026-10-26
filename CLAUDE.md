# moots

Backend for an iMessage-native social coordinator for UT Austin students. Users text a number, say what they want to do ("need 2 to hoop at greg tn"), and moots finds matching students and starts a group chat. No app; the website (bemoots.com, a separate project) only hands out the number.

The product succeeds only if matched people show up and come back. Fast, reliable matches matter more than features.

## Commands

```bash
npm run check        # typecheck + lint + format check + tests. Run before finishing any change.
npm test             # tests only
npm run sim          # text moots from the terminal (needs ANTHROPIC_API_KEY). Run it in several terminals to play several phones in one shared world.
npm run eval         # sample messages against the real model. Costs a few cents per run.
npm run db:generate  # after editing src/adapters/db/schema.ts
npm run format       # prettier
```

## Architecture

Ports and adapters. Full detail in `docs/architecture.md`.

- `src/domain`: pure rules, no I/O.
- `src/ports`: interfaces. `src/app` depends only on these.
- `src/agent`: system prompt and tool definitions.
- `src/app`: all product behavior, as functions of `(deps, ...args)`.
- `src/adapters`: Photon, Claude, Resend, Postgres, fakes.
- `src/main.ts`: the only place that picks concrete adapters.

## Rules that must hold

- **`src/app` never imports from `src/adapters`.** Add to a port instead.
- **All SQL lives in `src/adapters/db/store.ts`.**
- **The AI cannot text other users.** Do not add a tool that sends a message to anyone but the person in the thread. Invites are sent by code from templates in `src/app/copy.ts`.
- **Code enforces rules; the prompt only explains them.** A limit that matters (caps, eligibility, validation) belongs in a use case, with a test.
- **Every outbound text goes through `sendText`** in `src/app/outbox.ts`, polls included (`options.poll`). It applies opt-out, logging and nudge scheduling.
- **Never use `new Date()` or `Date.now()` in `src/app` or `src/domain`.** Use `deps.clock.now()` so tests can move time.
- **Nothing that changes goes in `SYSTEM_PROMPT`.** Per-turn data goes in `renderTurn`. Otherwise prompt caching silently breaks.
- **Tunable numbers go in `src/config/constants.ts`**, not inline.
- **Schema changes go through a migration** (`npm run db:generate`). Commit the generated SQL.
- **Expected failures return a result object** (`{ ok: false, reason }`), because the AI reads it. Throw only for bugs and outages.

## Conventions

- TypeScript strict, ESM, `.js` extensions on relative imports.
- Each file starts with a comment saying what it is for and why it exists. Exported functions have a TSDoc comment. Inline comments explain reasons, not mechanics.
- User-facing copy is lowercase and short, like a friend texting.
- Tests: pure rules in `tests/unit`, use cases in `tests/integration` using `createTestApp()` from `tests/helpers.ts` (in-memory Postgres, fakes, a clock you advance). Assert on what users would receive.
- Update the matching file in `docs/` in the same change. `docs/README.md` says which.

## Product decisions already made

Do not reopen these without the user asking. Reasons are in `docs/decisions/`.

- Onboarding: name, gender in text (male / female / other / rather not say, one per line), then for male or female "just guys/girls or anyone" (other and rather not say skip it and are always mixed), an iMessage poll of four interest categories (sports, hanging out, studying, other; typing works too), one usage example, then quiet. Interests are stored as those categories; requests stay specific and each activity maps to a category. See `docs/decisions/0013-interest-categories-by-poll.md`. The UT email (emailed link with a confirm button) is asked the first time someone files a request or says yes; what they tried is held and carried out when they verify. See `docs/decisions/0011-verify-email-at-first-commitment.md`.
- UT email: domain is `utexas.edu` or ends in `.utexas.edu`.
- Requests are on demand. Invites go out 5 at a time, 10 minutes apart. Max 4 invites per person per 24 hours. A request stays open until it starts or fills.
- Invites go first to people who picked the request's category; they get wave 1 to themselves. When they run short, later waves ask everyone else whether they would try it (wave 1 does, if nobody listed it), with a different invite; a yes adds the activity to their interests. See `docs/decisions/0008-fallback-to-everyone-when-matches-run-short.md`.
- Off-list activities are allowed (activity `other` plus a short name). Locations must be public or shared spaces, never homes or rooms.
- Anything a user types that others will read (name, activity name, location, game name, note) passes a word/place check in code and a separate AI check before it is saved. Blocked means nothing sent, ask to rephrase, flag. See `docs/decisions/0010-content-checks-and-off-list-activities.md`.
- Gender is never shown to anyone. A requester who wants their own gender only gets a same-gender game (only that gender invited); every other game is mixed and never invites anyone who wants their own gender only. See `docs/decisions/0014-gender-preference.md`.
- Someone asking for an activity another person already has going the same day is offered that game first (earliest filed first) and only files their own if they say no. Time and place don't need to match. See `docs/decisions/0015-offer-the-game-already-going.md`.
- Invites name the requester by first name only.
- The group chat starts at the first yes; each later yes is added with a one-line join message that repeats the plan. moots speaks in groups only for the intro, join lines and a called-off notice. See `docs/decisions/0009-rolling-group-chat.md`.
- Follow-up levels on every outbound text: 0 never nudge, 1 after 6 hours, 2 after about 15 minutes. Invites to other users are always 0. See `docs/follow-up-levels.md`.
- Default model is `claude-haiku-5-5`, set by `AGENT_MODEL`.

## Current state

As of 2026-10-26: the agent passes the eval set (55 of 55 cases) on `claude-haiku-5-5` against the real API. Messaging moved from Linq to Photon (see `docs/photon.md` and `docs/decisions/0007-photon-for-imessage.md`). Photon is written from its docs and not yet run against the account. Testing is on Photon's free plan: 10 allowlisted phones, group chats simulated. Production will be Business. Resend and Supabase have not been exercised yet. `docs/known-issues.md` lists what to verify; `docs/roadmap.md` has the order.

Photon delivers inbound texts over the SDK stream consumed in `src/main.ts`, not webhooks. Every send names the line the person texts (`users.line_phone`); keep it that way, because with several lines the SDK otherwise sends from a random number.

The agent ends each turn by calling the `send_reply` tool. Do not switch it back to structured output: that made the model skip its other tools (see `docs/agent.md`).

When working on the Claude integration, use the `claude-api` skill for current SDK usage rather than relying on memory.
