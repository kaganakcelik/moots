# 0001: Ports and adapters, with an in-process Postgres for tests

**Date:** 2026-10-12

## Decision

Application logic (`src/app`) depends only on interfaces (`src/ports`). The messaging provider (now Photon), Claude, Resend and the database are adapters behind those interfaces, chosen in `src/main.ts`.

Storage has one implementation, written against Postgres. Tests and the simulator run it on PGlite, a Postgres that runs inside the Node process.

## Why

- The messaging provider was chosen before we had an account, pricing or a confirmed API. It needed to be replaceable without touching product logic.
- Development had to proceed with no accounts at all. Fakes for messaging, email and the clock make the full product runnable and testable locally.
- Time-dependent behavior (nudges after 6 hours, waves every 10 minutes) is only testable with a clock that can be moved.

## Rejected

- **Calling the messaging provider and the database directly from handlers.** Fastest to write, but every test would need network mocks and the provider choice would be welded in.
- **A hand-written in-memory fake for storage.** It would have to reimplement the transaction that awards spots and the query that finds candidates, and would drift from the real SQL. Running the real SQL on PGlite tests what production runs.
- **A full ORM with repositories per entity.** More structure than a codebase this size needs.

## Cost

One file of interface declarations to keep in step with the store. The compiler enforces it.
