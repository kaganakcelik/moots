# moots

The backend for moots, an iMessage-native social coordinator for UT Austin students. A student texts the moots number, says what they want to do, and moots finds people who want the same thing and starts a group chat.

There is no app. This server is everything behind the phone number.

## Quick start

Requires Node 22 or newer.

```bash
npm install
npm run check      # typecheck, lint, format check, tests
npm run sim        # text moots from your terminal
```

`npm run check` needs no accounts. `npm run sim` needs a Claude API key: copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`.

### Trying it in the simulator

```
> hey                          start onboarding as phone 1
> kagan
> ka123@my.utexas.edu
> /verify                      tap the emailed link
> hoops and running
> /seed 6 basketball           add six onboarded hoopers
> need 2 to hoop at greg tonight at 7
```

Invites to the seeded users appear in your terminal as they go out.

To play several people at once, run `npm run sim` again in another terminal. The first terminal holds the simulated world and every later one joins it as another phone, so a request typed in one window arrives as an invite in another. `npm run sim -- 101` joins as a specific phone, such as a seeded user.

Useful to know:

- Nothing is stored. The world lives in the first terminal and is gone when it closes.
- Time follows the real clock. `/tick 10` jumps it forward for everyone.
- Between 11pm and 8am moots holds invites and nudges, and the simulator says so. Use `/tick` to jump to daytime.
- Type `/help` for every command.

## How it works

```
iPhone ─▶ Photon ─▶ SDK stream ─▶ job ─▶ Claude reads the text and calls tools
                                            │
                                            ▼
                             code enforces the rules and sends texts ─▶ Photon ─▶ iPhone
```

- **Photon** carries iMessages to and from our number. See [docs/photon.md](docs/photon.md).
- **Claude** understands what people write and replies.
- **Code** decides everything with consequences: who is invited, who gets a spot, when to nudge.
- **Postgres** (Supabase) stores users, messages, requests and scheduled work.

## Layout

```
src/
  config/     environment validation and every tunable number
  domain/     pure rules: activities, the UT email rule, nudge timing, matching
  ports/      interfaces for storage, messaging, email, the agent, the clock
  agent/      the system prompt and tool definitions
  app/        use cases: onboarding, requests, conversation
  adapters/   Photon, Claude, Resend, Postgres, and fakes
  http/       verification pages, admin endpoints
  jobs/       the background worker
  cli/        the terminal simulator
tests/        unit and integration tests
evals/        sample messages run against the real model
drizzle/      database migrations
docs/         design docs
```

## Docs

Start with [docs/README.md](docs/README.md).

- [Architecture](docs/architecture.md)
- [Message flows](docs/message-flows.md)
- [The agent](docs/agent.md)
- [Photon (iMessage)](docs/photon.md)
- [Operations and deploy](docs/operations.md)
- [Known issues](docs/known-issues.md)
- [Roadmap](docs/roadmap.md)

## Status

Built and tested locally against fakes and an in-process database, and the agent passes its eval set against the real Claude API. Not yet run against Photon, Resend or Supabase. [docs/known-issues.md](docs/known-issues.md) lists what to verify, and [docs/roadmap.md](docs/roadmap.md) gives the order.
