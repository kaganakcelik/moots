# 0003: Background work as a table in Postgres

**Date:** 2026-10-12

## Decision

Timed and asynchronous work (handling an inbound text, invite waves, nudges, settling a request, check-ins) is stored as rows in a `jobs` table and run by a worker in the same process as the web server.

## Why

- Nudges fire hours later and waves fire every 10 minutes. Timers in memory would be lost on every deploy.
- An AI reply can take several seconds, and inbound texts must be stored before they are worked on, so they are handled after they are saved. (This was first written for Linq's 10-second webhook deadline; with Photon's stream the same split keeps the stream loop fast.)
- One database is already required. A jobs table adds no infrastructure and is inspectable with SQL.
- Enqueueing happens in the same database as the change that caused it.

## Rejected

- **`setTimeout`.** Lost on restart.
- **Redis with a queue library.** A second service to run and pay for, with nothing at this scale to justify it.
- **A hosted scheduler or cron.** Too coarse for a 3-minute nudge, and splits the logic across systems.

## Cost

Polling every 2 seconds adds a small constant database load; each new inbound text pokes the worker so replies do not wait for the poll. Per-key ordering is in memory, which limits the service to one instance (see known issues).
