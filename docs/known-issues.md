# Known issues and open questions

What is risky, unconfirmed or deliberately limited in the current build. Delete an entry when it is resolved.

## Not yet verified against real services

| Area               | State                                                                                | To close it                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude agent**   | Written and unit-tested against a stand-in client. Never run against the real model. | Set `ANTHROPIC_API_KEY`, run `npm run sim` and `npm run eval`. The first run may surface an API detail to adjust (for example how structured output combines with tools on this model). |
| **Linq**           | Written from public docs.                                                            | Work through "To confirm in the sandbox" in [linq.md](linq.md).                                                                                                                         |
| **Resend**         | Written from the public API.                                                         | Send one real verification email.                                                                                                                                                       |
| **Supabase**       | The same SQL runs in tests on PGlite, but not yet against Supabase.                  | Run `npm run db:migrate` against a project and start the server.                                                                                                                        |
| **Prompt quality** | The system prompt has had no real-model iteration.                                   | Run the eval set, read the failures, adjust the prompt. Expect a few rounds.                                                                                                            |

## Product risks

### Density

With 40 to 50 users, a "tonight" request for basketball may reach a dozen people, and most will not answer in time. The code handles the result (partial groups, an honest "no takers" text, closing on the spot when nobody is eligible), but a string of unfilled requests will lose users. Options: seed requests yourself from a team account, concentrate launch on one activity, or run fixed weekly sessions alongside on-demand requests.

### A UT address does not prove someone is a student

Faculty, staff and some alumni have `utexas.edu` addresses. The rule accepts every subdomain. If this matters, add a blocklist of subdomains in `src/domain/utEmail.ts`.

### Verification emails may be filtered

University mail filters are strict with automated email. The email is deliberately plain, and the nudge mentions junk. Watch the gap between `awaiting_verification` and `awaiting_interests` in the funnel.

### Group chats expose phone numbers

Everyone in a group sees everyone's number. The invite says so. There is no way to undo it after the fact, and no blocking between users yet.

### Safety between users

Reports reach the team through `flag_for_human`, and someone must read `/admin/flags`. There is no automated action: no block list, no suspension. Before real growth, add the ability to suspend a user and to stop two specific users being matched.

### Prompt injection

Users can type instructions aimed at the model. The design limits the damage (the agent cannot text others or bypass code-enforced rules), but an injection could still make the agent say something off-brand to that same user, or file requests as them, up to the limit of 2 open requests.

## Technical limits

### Single instance only

Per-user ordering is enforced by an in-memory queue in the worker. With two server instances, two texts from one user could be handled at once. Fix by taking a Postgres advisory lock on the job's lock key when claiming it. Until then, run one instance.

### A failed turn is not retried

If the agent fails, the user gets the fallback text and has to send their message again. Automatic retry is unsafe because a turn may already have had side effects.

### An inbound job that fails after saving the message can duplicate it

`handleInbound` inserts the inbound message before running the agent. Agent errors are caught, but a database error after the insert would retry the job and insert the message again. Rare, and the effect is a duplicate line in history. Fix by giving inbound messages a unique provider event id.

### The "no takers" text can be lost in a crash

If the server dies between closing an unfilled request and texting the requester, the retry sees the request already closed and does not send. Narrow window, low stakes.

### A repeat crew reuses their old group chat

Linq returns the existing chat when asked to create one with the same people. Fix by naming each group when created (`PUT /v3/chats/{id}` with `display_name`), which Linq says makes the next create produce a new chat.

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
- Should people who said yes be told when a request ends partially filled? Currently they learn from the group chat.
- What should happen when a request needs 1 person and Linq's group minimum is 3 members? See [linq.md](linq.md).
- Should skill level affect matching? It is collected but unused.
