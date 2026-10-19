# Known issues and open questions

What is risky, unconfirmed or deliberately limited in the current build. Delete an entry when it is resolved.

## Not yet verified against real services

| Area               | State                                                                                                                                                                                                                                      | To close it                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| **Claude agent**   | Verified on 2026-10-17: the sample set (`npm run eval`) passes 47 of 47 on `claude-haiku-5-5` (2026-10-19); the wording case below is still occasionally flaky. Stress-tested in the simulator on 2026-10-13; see the open problems below. | Use `npm run sim` for a full onboarding and request, and add an eval case for anything it gets wrong. |
| **Photon**         | Written from Photon's docs and SDK types (2026-10-14). Not yet run against the account. Group chats can't be tested on the free plan.                                                                                                      | Work through "To confirm" in [photon.md](photon.md#to-confirm).                                       |
| **Resend**         | Written from the public API.                                                                                                                                                                                                               | Send one real verification email.                                                                     |
| **Supabase**       | The same SQL runs in tests on PGlite, but not yet against Supabase.                                                                                                                                                                        | Run `npm run db:migrate` against a project and start the server.                                      |
| **Prompt quality** | One round of tuning against the real model. 38 cases is a small sample.                                                                                                                                                                    | Add cases from real conversations as they come in.                                                    |

## Product risks

### Density

With 40 to 50 users, a "tonight" request for basketball may reach a dozen people, and most will not answer in time. The code handles the result (partial groups, an honest "no takers" text, closing on the spot when nobody is eligible), but a string of unfilled requests will lose users. Options: seed requests yourself from a team account, concentrate launch on one activity, or run fixed weekly sessions alongside on-demand requests.

When few people listed a sport, requests now fall back to asking everyone else whether they would try it ([decision 0008](decisions/0008-fallback-to-everyone-when-matches-run-short.md)). That helps fill games but sends more texts about things people did not list. Watch for opt-outs right after a "would you be down to try it?" invite.

### A UT address does not prove someone is a student

Faculty, staff and some alumni have `utexas.edu` addresses. The rule accepts every subdomain. If this matters, add a blocklist of subdomains in `src/domain/utEmail.ts`.

### Verification emails may be filtered

University mail filters are strict with automated email. The email is deliberately plain, and the nudge mentions junk. Watch how many people have a held action (`users.held_action` not null) but never verify: that is a request or yes lost to the email step.

### Group chats expose phone numbers

Everyone in a group sees everyone's number. The invite says so. There is no way to undo it after the fact, and no blocking between users yet.

### Safety between users

Reports reach the team through `flag_for_human`, and someone must read `/admin/flags`. There is no automated action: no block list, no suspension. Before real growth, add the ability to suspend a user and to stop two specific users being matched.

### Prompt injection

Users can type instructions aimed at the model. The design limits the damage (the agent cannot text others or bypass code-enforced rules), but an injection could still make the agent say something off-brand to that same user, or file requests as them, up to the limits of 2 open requests and 5 a day.

## Technical limits

### Single instance only

Per-user ordering is enforced by an in-memory queue in the worker. With two server instances, two texts from one user could be handled at once. Fix by taking a Postgres advisory lock on the job's lock key when claiming it. Until then, run one instance.

### A failed turn is not retried

If the agent fails, the user gets the fallback text and has to send their message again. Automatic retry is unsafe because a turn may already have had side effects.

### An inbound job that fails after saving the message can duplicate it

`handleInbound` inserts the inbound message before running the agent. Agent errors are caught, but a database error after the insert would retry the job and insert the message again. Rare, and the effect is a duplicate line in history. Fix by giving inbound messages a unique provider event id.

### The "no takers" text can be lost in a crash

If the server dies between closing an unfilled request and texting the requester, the retry sees the request already closed and does not send. Narrow window, low stakes.

### A repeat crew may reuse their old group chat

Unconfirmed with Photon: creating a group with exactly the same people may return their earlier chat, as it did with Linq. If it does, name each group when created (`space.rename(...)`) and check whether that forces a new chat.

### A send retried after a restart can go out twice

Photon's `space.send` takes no idempotency key, so `PhotonMessaging` de-duplicates retries in memory. If the server dies after Photon accepted a text but before it was recorded, the retry after restart sends it again. Narrow window. See [photon.md](photon.md#idempotency).

### Texts sent while the server is down may be lost

Unconfirmed whether Photon's stream replays texts that arrived while the server was stopped (a deploy, a crash). If it doesn't, those texts are never answered. Test this first; the fix would be a reconciliation step at startup or a backup webhook. See [photon.md](photon.md#to-confirm).

### Group chats only exist on Photon Business

On the free and Pro plans the adapter simulates the group by texting each member the intro. Real group behavior (who can see whom, Android members, the 3-member minimum) can only be checked after upgrading.

### One person on two handles is two users

iMessage can send from a phone number or an Apple ID email. moots keys users by whichever handle arrives, so someone who texts from both would get two profiles. Rare; merge by hand if it happens.

### The "asked everyone" heads-up replaces a pending nudge

Any text moots sends cancels the nudge waiting on an earlier one, so a requester never gets two nudges. The one-time "asked everyone who's around" text does this too: if moots had just asked the requester a question, that question is no longer nudged.

### Someone in a group chat who texts STOP keeps their spot

A yes followed by STOP frees the spot if they were not in the group chat yet (the game reopens if it had filled). Someone already in the chat keeps their spot, since STOP means "stop texting me", not "I'm out". To leave a game they joined, they tell moots they can't make it (`leave_game`).

### Private homes as a location

A requester can name their own place ("at my place"). Invites then read "Alex needs 2 for watching the cowboys game at my place", which is the wrong perspective for the reader, and it sends strangers to a private home. Whether moots should allow that, or steer toward public places, is an open product question.

### The content check can be wrong in both directions

The AI check judges meaning, so it can block an innocent plan or miss a sly one. It is told to allow when unsure. Blocks are flagged with what was typed and why, so read them for mistakes. It blocks a bare "sam's" as a location (someone's place) but allows known spots like Torchy's or Mozart's. Each request and each name set costs one extra AI call.

### "nobody's listed it yet" is sometimes left out

When a listed activity has no takers yet, the request is filed correctly but the reply occasionally skips saying so (about 1 run in 4 of that eval case).

### Removing someone may leave a group too small

When a player drops out, moots removes them from the group chat. If that would leave only the organizer and moots' number, iMessage may refuse (groups need at least 3 members). The removal error is logged and ignored: they are still out of the game and the group is told. Unconfirmed on Photon.

### Quiet-hours math ignores daylight saving changes

On the two nights a year the clocks change, a deferred nudge lands an hour off.

### The daily invite cap is a rolling 24 hours

Not a calendar day. Someone invited at 9pm and 10pm can be invited again at 9:01pm the next day.

### Tables grow without pruning

`jobs`, `messages` and `inbound_events` are never deleted. Fine for a long time at this scale.

### Images and other media are ignored

A message with only a photo produces no reply. A photo with a caption is handled as its caption.

### No resolve action for flags

Flags are closed by setting `resolved_at` in the database.

## Open product questions

- Should moots tell the requester who declined, or only who joined? Currently only who joined.
- Should people who said yes be told when a request ends partially filled? Currently they see who joined in the group chat.
- What should happen when a request needs 1 person, if Photon's group minimum of 3 does not count our own number? See [photon.md](photon.md#to-confirm).
- Should skill level affect matching? It is collected but unused.
