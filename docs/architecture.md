# Architecture

moots has no app. A student texts a phone number, and this server is everything behind that number. Photon carries the messages, Claude reads and writes them, and the code in this repository decides what actually happens.

## The path of one text

```
student's iPhone
      │  iMessage
      ▼
  Photon ── SDK message stream ──▶ main.ts
                                         │ 1. keep only what a person wrote
                                         │    (adapters/photon/inbound.ts)
                                         │ 2. save the event (app/inbox.ts)
                                         │ 3. enqueue an `inbound` job
                                         ▼
                                    jobs/worker.ts ── picks up the job
                                         │
                                         ▼
                                app/conversation.ts ── handleInbound
                                         │ builds the turn (state + recent messages)
                                         ▼
                              adapters/anthropic/agent.ts ── Claude
                                         │ asks for tools
                                         ▼
                                   app/tools.ts ── validates, calls a use case
                                         │
                       app/onboarding.ts · app/requests.ts
                                         │
                                         ▼
                                  app/outbox.ts ── sendText
                                         │ logs the text, schedules a nudge
                                         ▼
                              adapters/photon/client.ts ──▶ Photon ──▶ iPhone
                                 (from the line the person texts)
```

## Layers

The code is organised as ports and adapters. Dependencies point inward: outer layers know about inner ones, never the reverse.

| Layer          | Folder                                           | Contains                                                                                    | May import           |
| -------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------- | -------------------- |
| Domain         | `src/domain`                                     | Pure rules: the activity list, the UT email rule, follow-up timing, wave selection. No I/O. | Nothing              |
| Ports          | `src/ports`                                      | Interfaces for storage, messaging, email, the agent and the clock                           | Domain               |
| Agent contract | `src/agent`                                      | The system prompt and the tool definitions. Provider-independent.                           | Domain, ports        |
| Application    | `src/app`                                        | Use cases: onboarding, requests, conversation. All product behavior.                        | Domain, ports, agent |
| Adapters       | `src/adapters`                                   | Photon, Claude, Resend, Postgres, and fakes                                                 | Everything above     |
| Entry points   | `src/http`, `src/jobs`, `src/cli`, `src/main.ts` | The web server, the worker, the simulator, and wiring                                       | Everything           |

Two rules keep this honest:

- **`src/app` never imports from `src/adapters`.** It receives a `Deps` object (`src/app/deps.ts`) holding the ports. `src/main.ts` is the only place that decides which adapter sits behind each port.
- **All SQL lives in `src/adapters/db/store.ts`.** Use cases call methods on the storage port.

The payoff is that the whole product runs with no accounts. Tests and the simulator use an in-process Postgres (PGlite), fake messaging and email, and a clock that moves on command. Replacing Photon means writing one new folder in `src/adapters` and changing `src/main.ts`; this is how the switch from Linq was done (see [decisions/0007](decisions/0007-photon-for-imessage.md)).

## AI and code

The split between what Claude decides and what code decides is the most important design choice in the system.

| Claude                                      | Code                                           |
| ------------------------------------------- | ---------------------------------------------- |
| Understands what the person wrote           | Validates the UT email                         |
| Asks follow-up questions and writes replies | Picks who gets invited, and how many at a time |
| Maps free text onto activities              | Enforces the invite cap and quiet hours        |
| Chooses the follow-up level                 | Awards spots when several people say yes       |
| Calls tools                                 | Creates group chats and sends every text       |

Claude has no tool that texts another user. It can file a request; code sends the invites. A confused or manipulated model can therefore waste one user's turn, but it cannot spam the user base. See [agent.md](agent.md).

## Background work

Anything that happens later, or that should not hold up the inbound stream, is a row in the `jobs` table:

| Job       | When it runs                                         | What it does                                                                                 |
| --------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `inbound` | Immediately                                          | Handles one text from a user                                                                 |
| `wave`    | Now, then every 10 minutes                           | Sends the next batch of invites for a request                                                |
| `settle`  | At the start time, if the request is still open      | Closes it as partial or unfilled; tells the requester if nobody came                         |
| `group`   | After each yes                                       | Creates the group chat at the first yes, then adds each new person and posts their join line |
| `nudge`   | 6 hours or about 15 minutes after an unanswered text | Sends one nudge                                                                              |
| `checkin` | 2 hours after a meetup's start                       | Asks everyone whether it happened                                                            |

The worker (`src/jobs/worker.ts`) polls for due jobs. Jobs that share a lock key run one at a time: everything for one phone number shares a key, and so does everything for one request. Failed jobs retry with backoff and, after five attempts, are marked failed and flagged for a person.

Because jobs live in the database, a restart or deploy loses nothing.

## Reliability rules

- **Inbox first.** An inbound event is stored before anything acts on it, so a crash cannot lose a text that was received.
- **Duplicates are dropped.** Photon may replay an event after a reconnect; the event id is the inbox's primary key.
- **Sends are idempotent within a process.** Every outbound text carries a key that is stable across retries. Photon takes no key, so the adapter remembers recent keys in memory (see [photon.md](photon.md#idempotency)).
- **Closing happens once.** `requests.close` only succeeds on an open request, so two paths racing to settle cannot both create a group.
- **Spots are awarded in a transaction** with the request row locked.
- **The user always hears something.** If the agent fails, the user gets a short apology and the failure is flagged.

## Where to make common changes

| To change                                       | Edit                                                    |
| ----------------------------------------------- | ------------------------------------------------------- |
| A number (wave size, delays, caps, quiet hours) | `src/config/constants.ts`                               |
| The list of activities                          | `src/domain/activities.ts`                              |
| Wording of invites, group intros, system texts  | `src/app/copy.ts`                                       |
| How the AI talks or decides                     | `src/agent/prompt.ts`                                   |
| What the AI is able to do                       | `src/agent/tools.ts` and `src/app/tools.ts`             |
| A table                                         | `src/adapters/db/schema.ts`, then `npm run db:generate` |
| The model                                       | `AGENT_MODEL` in the environment                        |
