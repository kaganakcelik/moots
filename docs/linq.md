# Linq

Linq is the provider that sends and receives iMessages on our number. All Linq-specific code is in `src/adapters/linq/`. Nothing outside that folder knows Linq exists, apart from the webhook route in `src/http/app.ts`.

**Status: written from Linq's public docs, not yet run against a real account.** (A sandbox account exists as of 2026-10-13; nothing has been sent through it yet.) The adapter is covered by tests against the documented shapes, but the first sandbox session should confirm every item in "To confirm" below.

## What we use

| Purpose                | Call                                                                      | In code                         |
| ---------------------- | ------------------------------------------------------------------------- | ------------------------------- |
| Send a one-to-one text | `POST /api/partner/v3/messages` with `to` and `message.parts`             | `LinqMessaging.sendText`        |
| Create a group chat    | `POST /api/partner/v3/chats` with `from`, `to` (several), `message.parts` | `LinqMessaging.createGroupChat` |
| Receive texts          | Webhook, event `message.received`                                         | `parseLinqInbound`              |

- **Base URL:** `https://api.linqapp.com/api/partner/v3`
- **Auth:** `Authorization: Bearer <LINQ_API_KEY>`
- **Idempotency:** `message.idempotency_key` inside the message object, not a header. A repeated key returns the original result instead of sending again.

## Webhooks

Create the subscription with:

```
npm run linq:subscribe -- https://<your-public-host>
```

It calls `POST /v3/webhook-subscriptions` for the `message.received` event and prints the signing secret. **Linq returns that secret only once, in the create response, and it cannot be looked up afterwards.** Copy it into `LINQ_WEBHOOK_SECRET` immediately. If it is lost, delete the subscription and create it again.

The webhook version is chosen by a query parameter on the target URL, so the subscription's URL is `https://<host>/webhooks/linq?version=2026-02-03`. The parser reads that version's shape:

```json
{
  "event_type": "message.received",
  "event_id": "…",
  "data": {
    "direction": "inbound",
    "chat": { "id": "…", "is_group": false },
    "sender_handle": { "handle": "+15125550100", "is_me": false },
    "parts": [{ "type": "text", "value": "hey moots" }]
  }
}
```

The older `2025-01-01` version uses different field names (`data.from`, `data.chat_id`, `data.message.parts`) and will not parse.

### Signature

Linq signs with the Standard Webhooks scheme:

- Headers: `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,<base64>`).
- Signed content: `{webhook-id}.{webhook-timestamp}.{raw body}`.
- Key: the secret with its `whsec_` prefix removed, base64-decoded.
- Requests more than 5 minutes old are rejected.

The signing secret goes in `LINQ_WEBHOOK_SECRET`. Verification is in `verifyLinqSignature`.

### Delivery

- Linq expects a 2xx within 10 seconds. We store the event, enqueue a job and answer immediately; the AI reply happens in the worker.
- Delivery is at-least-once. Duplicates are dropped by event id.
- Linq retries on 5xx and 429 for about 30 minutes. It does not retry on 4xx, so a bad signature is not retried.

## Constraints that shaped the code

| Linq rule                                                                     | Consequence                                                                                                                            |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A chat's first message cannot contain a link                                  | The group intro (`copy.groupIntro`) is plain text. A test asserts it has no URL.                                                       |
| Creating a chat with the same sender and recipients returns the existing chat | A repeat crew lands in their old group chat. Acceptable for now; see known issues.                                                     |
| Up to 31 recipients per group                                                 | Requests are capped at 10 people, well under it                                                                                        |
| Groups must keep at least 3 members                                           | A one-person request makes a group of the requester, the joiner and our number. Whether our number counts toward the 3 is unconfirmed. |
| No delivery or read receipts in groups                                        | We do not depend on receipts anywhere                                                                                                  |
| A number that loses delivery ability gets 403 on sends                        | Surfaces as `LinqError`; the job retries, then flags                                                                                   |

## To confirm in the sandbox

1. **`POST /v3/messages` response shape.** We read `message.id` if present and tolerate its absence.
2. **`POST /v3/messages` with one number.** The docs say Linq picks the line when `from` is omitted. With a single number this should always be ours.
3. **`POST /v3/chats` response shape.** We read `chat.id`.
4. **The inbound payload**, by logging a real one. Compare with the shape above.
5. **Whether our own outbound texts come back as webhook events.** The parser drops events where `sender_handle.is_me` is true or `direction` is `outbound`.
6. **The 3-member minimum** for a group of two users plus our number.
7. **Rate limits** on creating chats and on sending.
8. **Rules for texting someone who has not texted us first.** Invites go to users who have all texted us during onboarding, so this should not bite, but confirm it.
9. **Pricing.** Not published. Get it in writing.

When something is confirmed or turns out different, update this file and delete the matching entry in [known-issues.md](known-issues.md).

## Testing without Linq

Set `MESSAGING_PROVIDER=console` (the default). Texts are logged instead of sent, and the webhook route is disabled. To exercise the full conversation, use `npm run sim`.

To test the real webhook path locally, expose the server with a tunnel (for example `ngrok http 3000`), set `PUBLIC_BASE_URL` to the tunnel address, and point a Linq sandbox subscription at it.

## Replacing Linq

Implement the `Messaging` interface (`src/ports/services.ts`) in a new adapter folder, add a webhook parser that returns an `InboundPayload`, and select it in `src/main.ts`. Nothing in `src/app` changes.
