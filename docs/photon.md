# Photon (iMessage)

Photon is the provider that sends and receives iMessages for moots. All Photon code is in `src/adapters/photon/`; the only other place that knows Photon exists is `src/main.ts`, which connects to it at startup.

**Status:** written from Photon's documentation (Stable, read in full on 2026-10-14) and the `@spectrum-ts` 12.10.1 type definitions. Not yet run against the account. The first session on the free plan should work through [To confirm](#to-confirm).

Docs: https://photon.codes/docs (machine-readable: https://docs.photon.codes/llms-full.txt). Support: help@photon.codes, or ryan@photon.codes for integration questions.

## How moots talks to Photon

```
iPhone ─▶ Photon line ─▶ SDK message stream ─▶ main.ts ─▶ inbox ─▶ inbound job ─▶ Claude
                                                                                   │
iPhone ◀─ Photon line ◀─ SDK space.send() ◀── PhotonMessaging ◀── outbox ◀─────────┘
```

- **One SDK instance does both directions.** `src/adapters/photon/spectrum.ts` creates a `Spectrum` instance with the iMessage provider (`@spectrum-ts/core` and `@spectrum-ts/imessage`, the lean install). It authenticates with the project id and secret and renews its own tokens.
- **Sending needs the SDK.** Photon has no HTTP endpoint for sending a message. `PhotonMessaging` (`client.ts`) implements the `Messaging` port over two SDK calls:
  - `im.space.create(to)` then `space.send(text)`, for a one-to-one text;
  - `im.space.create([a, b])` then `space.send(intro)`, for a group chat, created at a request's first yes;
  - `im.space.get(chatId, { phone: line })` then `space.add(phone)` and `space.send(line)`, to add each later yes and post their join line;
  - `space.remove(phone)`, to take out someone who dropped out.
- **Receiving uses the SDK stream, not webhooks.** `main.ts` loops over `imessage(app).messages`. Each message goes through `parsePhotonInbound` (`inbound.ts`), then `receiveInbound` (`src/app/inbox.ts`), which saves it to `inbound_events` and queues the `inbound` job. That is the same inbox-first path the old webhook used.
- **No public URL or tunnel is needed.** The stream is an outbound connection from our server, so `npm run dev` on a laptop receives real texts.

### Why the stream and not webhooks

Photon also offers signed webhooks. We don't use them because:

- **Webhooks lose texts when we're down.** They retry for about 30 seconds (six attempts) and then drop the event, with no dead-letter queue.
- **The stream can catch up.** It is a connection our process holds, and Photon describes a durable catch-up log that replays events after a reconnect (but see [To confirm](#to-confirm) item 1).
- **We need the SDK anyway.** It has to be in-process to send, so the stream costs nothing extra.
- **One process is already the rule.** We run a single server instance anyway (see [known-issues.md](known-issues.md)).

If the stream ever ends on its own, the server logs a fatal error and exits so the host restarts it. A server that can't hear anyone shouldn't keep running.

### What the stream delivers, and what we keep

The stream carries everything that happens on our lines. `parsePhotonInbound` keeps only what a person said to moots:

| Arrives as                                   | What moots does                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                                       | Handled. Blank text is ignored.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `reaction` (a tapback)                       | Only a tapback **on an invite** is handled, as a line like `(reacted 👍 to "Sam needs 2 for hoops…")`; 👍 or ❤️ is a yes and 👎 a no. A tapback on any other message is ignored: once, a ❤️ on "on it, asking around" made the AI file the same request twice. The invite is matched by the reacted message's id, or failing that its text (to confirm: whether Photon's reaction target id equals the id `space.send` returned). |
| A message in a group chat                    | Dropped on arrival in `receiveInbound`: not saved anywhere, never seen by the AI, never answered.                                                                                                                                                                                                                                                                                                                                 |
| `read` receipts                              | Ignored. They arrive in bursts (one per reader per message), and Photon warns that answering them is a classic bug.                                                                                                                                                                                                                                                                                                               |
| `typing`, `addMember`, `rename`, `avatar`, … | Ignored                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `attachment` (photos, voice memos)           | Ignored, as before                                                                                                                                                                                                                                                                                                                                                                                                                |
| Our own sends echoed back                    | Ignored (`direction: "outbound"`)                                                                                                                                                                                                                                                                                                                                                                                                 |
| Any type Photon adds later                   | Ignored, so a new type can't crash the loop                                                                                                                                                                                                                                                                                                                                                                                       |

A sender is identified by `sender.id`, the handle Apple reports. Usually that's an E.164 phone number, but iMessage can also send from an **Apple ID email**. moots stores whichever handle arrives in `users.phone` and treats it as the person's identity, which works: replies go back to the same handle. One person who texts from both their number and their email would appear as two users; that's rare, and acceptable for now.

### Polls

The signup interests question is a native iMessage poll, sent with the SDK's `poll(title, options)`. Taps come back on the stream as `poll_option` messages: the option's title, `selected` true or false, and `pollMessageGuid`, the poll's message id, which moots stores to ignore taps on any other poll. There is no "done": a person can tap and untap freely. moots saves 4 seconds after the first tap, shows the typing bubble meanwhile, and lets later taps update the answer. Waiting 30 seconds after the last tap, as first built, made people think nothing happened.

Needs SDK 12.13.0 or later. On 12.10.1 every vote was dropped with a parse error, because Photon sends vote events without the poll's title. What phones without iMessage polls (older iOS, Android) show is not yet confirmed.

### Read receipts and typing

- **Read receipts.** As soon as a one-to-one text is saved, moots marks it read (`message.read()`, called from `markRead` in `inbound.ts`), so the sender sees "Read". iMessage marks the whole chat read up to that text. Group messages are never marked read. A failure is logged and ignored, since the text is already saved.
- **Typing indicator.** While the AI writes a reply to a text, the sender sees "…" (`space.startTyping()` / `stopTyping()` through the `setTyping` port, called in `handleInbound`). Not shown for nudges, which nobody is waiting on. A failure is logged and the reply still goes out.
- **Chat background.** Each person's chat with moots gets one of Messages' built-in backgrounds (`chatBackground` in `src/config/constants.ts`, Sky Haze), sent with `space.send(background({ preset }))` through the `setChatBackground` port. It is set after the reply to their next text and recorded in `users.chat_background`, so it is set once and again only when the setting changes. A failure is logged and retried on their next text. Group chats never get one. Photon's presets: `skyDusk`, `skyHaze`, `skySunset`, `skyClear`, `skySunrise`, `skyDawn`, `waterLight`, `waterDark`, `auroraGreen`, `auroraPurple`, `auroraPink`, and `color…` gradients (`colorMango`, `colorIce`, `colorPlum`, `colorDeepSea`, …).
- Photon also reports when people read moots' texts, but only from people who turned on "Send Read Receipts" on their iPhone. moots ignores those for now.

## Plans

|                    | Free (testing now)                                                                                          | Pro ($25/month)            | Business ($250 per line per month)                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------ |
| Our number         | **Shared pool.** Each user may be given a **different** number.                                             | Shared pool                | **Dedicated.** Everyone texts the same number.               |
| Who moots can text | Only the **10 users added in the dashboard**. Anyone else fails with `Target not allowed for this project`. | Up to 100 registered users | Anyone                                                       |
| Group chats        | **Cannot be created.** No group events.                                                                     | Same as Free               | Create, add and remove members, rename, receive group events |
| Auto-scale         | n/a                                                                                                         | n/a                        | Required: Photon adds lines as traffic grows                 |

The production plan is **Business**. The free plan is for testing with a handful of real phones.

### Testing on the free plan

Everything except the group chat itself works on the free plan: onboarding, requests, invites, answers, nudges, check-ins, STOP.

`PhotonMessaging` sees `lineType: "shared"` (fetched once at startup from `GET https://spectrum.photon.codes/projects/{id}/imessage/`) and **simulates** the group chat:

- At a request's first yes, each member gets the intro one-to-one, prefixed with "(test mode: photon's free plan can't make group chats, so this is where the group chat would start)". It also logs `group chat simulated`.
- When someone else says yes, adding them does nothing, and the join line ("alex is in: …") is texted to every member, including the new one, prefixed with "(test mode: this would be posted in the group chat)". The called-off notice works the same way.

On Business the same code creates, grows and posts in a real group, with no change needed.

Setup:

1. Dashboard → your project → **Settings**: copy the project id and secret into `.env` as `SPECTRUM_PROJECT_ID` and `SPECTRUM_PROJECT_SECRET`.
2. Dashboard → **Users**: add each tester's number (up to 10).
3. In `.env`, set `MESSAGING_PROVIDER=photon`. `MOOTS_NUMBER` can stay empty on the free plan, since testers may have different numbers.
4. Run `npm run dev`, then text the number the dashboard assigned to you. The log line `moots is running` shows `photonLines: "shared"`.

If a send fails with `Target not allowed for this project`, the handle you added doesn't match the one Apple uses. Text https://debug.photon.codes from that phone: the bot replies with the exact handle, which is sometimes the Apple ID email. Add that handle instead.

## Moving from Free (shared number) to Business (dedicated number)

**Code: nothing changes.**

- The SDK and every call are the same.
- At startup the adapter reads `dedicated` instead of `shared`, so real group chats start and the test-mode simulation switches off.
- The 10-user allowlist no longer applies.

**Data: nothing is lost.** Users are keyed by _their_ handle, not our number, so profiles, interests, message history and requests all carry over.

**What changes is the number people text.**

- Testers who texted a shared-pool number now text the new dedicated number. iMessage shows it as a new conversation, and the old thread goes quiet.
- At ten testers that's a one-line heads-up. Their stored line updates the first time they text the new number.

**The rule that avoids any real problem:** never put the free-plan shared number on bemoots.com or send it to the waitlist. Upgrade first, then publish the dedicated number.

Checklist:

1. Upgrade: `photon projects upgrade business`, or in the dashboard. Wait until the dedicated line appears under **Lines**.
2. Restart the server. The SDK learns about new lines only when it renews its token, so a restart makes the new line take effect immediately.
3. Set `MOOTS_NUMBER` to the dedicated number. It's shown on the verification success page.
4. Text each tester the new number from your own phone.
5. Run one request end to end with two real phones and check that a **real** group chat forms.
6. Only then put the number on bemoots.com and send it to the waitlist.

## Lines: why every send names one

Business requires auto-scale, which adds a second dedicated number when traffic grows. With two or more lines, the SDK:

- **sends from a random line** when `space.create()` isn't told which one, so a person could suddenly hear from a number they've never seen;
- **requires the line** for `space.get(chatId)`.

So moots pins each person to the line they text:

- **Recorded on every inbound text.** The text's `space.phone` is saved as `users.line_phone` (`handleInbound` in `src/app/conversation.ts`). If they text a different line later, it updates.
- **Used on every send.** `sendText` in `src/app/outbox.ts` passes `user.linePhone` to the adapter, which passes it to `space.create(to, { phone })`.
- **Group chats use the requester's line.** The line is stored as `requests.group_line_phone`, so later sends into that chat can name it.
- **Shared pool: nothing to pin.** `space.phone` there is the literal `"shared"`, stored as null and never passed.

Members of a group who texted a different line from the requester will see the group come from the requester's line. That's unavoidable with more than one number, and only possible once there are several lines.

Photon also has `GET /projects/{id}/lines/route`, which picks the best line for a _new_ user. Using it means bemoots.com hands out a number per signup instead of one fixed number. Not needed until there is a second line (see [roadmap.md](roadmap.md)).

## Limits

| Limit                                                                 | What it means for moots                                                                                                                                                                       |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **5,000 sends per server per day** (hard)                             | Far above current use. Crossing it raises Apple's ban risk; the fix is more capacity, not retries.                                                                                            |
| **50 new conversations per line per day**                             | Counts our _first_ message to someone we've never messaged. moots only texts people who texted it first, so invites shouldn't count. Whether a new group chat counts is unconfirmed (item 3). |
| **About 400–500 users per line** (Photon's guidance)                  | One Business line covers the first semester. Auto-scale adds lines beyond that.                                                                                                               |
| **Management API: 5 requests per second per project**                 | Only used once at startup.                                                                                                                                                                    |
| **Lines with no traffic for about 2 months are deactivated by Apple** | Keep every line in use.                                                                                                                                                                       |

## Deliverability

Apple can't read iMessages, so it flags lines on behavior. Photon says nearly every flag comes from five patterns. Here is how moots stands on each:

| Pattern that gets lines flagged            | moots                                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Cold outreach to people who never opted in | Never. Users text first, and invites only go to onboarded users.                                              |
| Burst sending (100+ in a tight window)     | Invites go out 5 at a time, 10 minutes apart                                                                  |
| Broadcasting without conversation          | Every text is part of a two-way thread                                                                        |
| Hammering non-responders                   | One nudge per unanswered text; invites are never nudged. Photon's ceiling is 2–3 follow-ups spread over days. |
| Off-hours sending (3am)                    | Quiet hours, 11pm–8am Central                                                                                 |

Photon also recommends things moots doesn't do yet:

- **Debounce bursts.** Treat "need 2" / "for hoops" / "tmrw 5pm" as one turn, not three. This is also stress-test problem 7.
- **Share our contact card after the first exchange.** Once saved, Apple's "Report Junk" banner disappears for good. Supported through `space.shareContactCard()`.
- **Keep links out of a conversation's first message.** moots already does this: the verification link goes by email, never by text.

Photon reports that a conversation becomes trusted once the user has sent at least three messages. Onboarding gets there on its own (name, email, interests).

## Errors worth knowing

| Error                                                              | Meaning                                                     | Fix                                                                                 |
| ------------------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `Target not allowed for this project`                              | Free/Pro: the recipient isn't in the dashboard's Users list | Add them; check the real handle with debug.photon.codes                             |
| `UnsupportedError` on group creation                               | A shared line was asked for a group                         | Expected on Free; the adapter simulates the group instead                           |
| `Photon refused the project credentials` at boot                   | Wrong project id or secret                                  | Re-copy from dashboard Settings, or rotate with `photon projects regenerate-secret` |
| Rate limit codes (`dailyLimitExceeded`, `recipientCoolingDown`, …) | A quota was hit                                             | The job retries with backoff and is flagged after 5 attempts                        |

## Idempotency

Spectrum's `space.send` takes no idempotency key. The lower-level `@photon-ai/advanced-imessage` kit has `clientMessageId`, but Spectrum doesn't expose it. So `PhotonMessaging` remembers the last 5,000 idempotency keys in memory: a job retried in the same process won't text twice. A retry _after a restart_ could, in the narrow case where a send went through but the server died before recording it. See [To confirm](#to-confirm) item 2.

## To confirm

Work through these on the free plan, and ask Photon what can't be tested:

1. **Does the stream replay texts that arrived while the server was fully stopped** (a deploy or a crash), or only across brief reconnects? On Free as well as Business?
   - Test: stop the server, text it, start it again, and see whether the text is answered.
   - If it isn't replayed, add a reconciliation step at startup, or register a webhook as a backup.
2. **Does `space.send` support an idempotency key?** If not, should we use the advanced kit's `clientMessageId` for sends?
3. **Does creating a group with people who already text us count toward the 50 new conversations per day?**
4. **Adding an Android/SMS person to an iMessage group:** is it refused, or does it create a new chat? moots adds people to a request's chat as they say yes (`space.add`). If it creates a new chat, the stored chat id would be stale.
5. **Does a re-add fail?** If the server dies between adding someone and recording it, the retry adds them again. The advanced kit rejects "already in the group"; whether Spectrum's `space.add` throws on it is unknown. If it does, the `group` job fails five times and is flagged.
6. **What does a real inbound message look like?** Log one and compare with `parsePhotonInbound`'s assumptions: `sender.id`, `space.type`, `space.phone`, and `content.target` on reactions.
7. **Does `im.space.create(handle)` for a DM reuse the existing conversation** rather than starting a new one each time? The docs' webhook example uses `im.space(user)`, while the types expose `space.create`.
8. **Is our line counted in a group's 3-member minimum?** This decides whether a one-person request (requester + one joiner) can have a group chat.
