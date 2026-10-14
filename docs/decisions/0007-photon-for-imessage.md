# 0007: Photon for iMessage, received over the SDK stream

**Date:** 2026-10-14

## Decision

moots sends and receives iMessages through Photon (the `spectrum-ts` SDK). Inbound texts come from the SDK's live message stream, not webhooks. Testing runs on Photon's free plan; production runs on Business ($250 per dedicated line per month). This replaces Linq, which was written against public docs but never run.

## Why Photon

- **Group chats** on Business: create, add members as people join, rename, and receive group events. That is everything moots needs, including the planned rolling group chat.
- **A free plan to test on** with real phones, before paying for a line.
- **Built for iMessage agents**, with explicit guidance on keeping a line healthy (see [photon.md](../photon.md)).

## Why the stream, not webhooks

- Webhooks retry for about 30 seconds and then drop the event. The stream is a connection our own process holds, with a catch-up log on reconnect.
- Sending needs the SDK in-process anyway, because Photon has no HTTP send endpoint.
- No public URL is needed, so local testing needs no tunnel.

## Rejected

- **Linq.** Viable, but never exercised; the switch was made before the sandbox was tried.
- **Sendblue.** Group messaging is only on its top plans, and adding people to a group is in beta.
- **Self-hosted (BlueBubbles on a Mac).** Cheapest, but one machine becomes the whole product's uptime.
- **Photon webhooks.** See above. Worth adding later only as a backup, if the stream turns out not to replay texts sent while the server was down.

## Consequences

- Group chats can't be tested on the free plan. The adapter simulates them by texting each member the intro.
- The free plan only texts 10 users added in the dashboard.
- Each person is pinned to the line they text (`users.line_phone`), because with several lines the SDK otherwise picks one at random.
- `space.send` has no idempotency key; retries are de-duplicated in memory only.

## How to revisit

If Photon's stream loses texts across restarts, or a line gets flagged repeatedly, add webhooks as a backup or compare against another provider. Only `src/adapters/photon/` and `src/main.ts` change.
