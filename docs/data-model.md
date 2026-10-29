# Data model

Postgres, hosted on Supabase in production. The schema is defined in `src/adapters/db/schema.ts`; that file is the source of truth and this doc explains the reasoning.

## Changing the schema

1. Edit `src/adapters/db/schema.ts`.
2. Run `npm run db:generate`. It writes a SQL migration into `drizzle/`.
3. Read the generated SQL, then commit it with the schema change.
4. Migrations are applied by `npm run db:migrate` in production, and automatically at startup for local and test databases.

Never change the database by hand. A change that is not in `drizzle/` will be missing from every other environment.

### Row-level security on every table

Supabase serves every table in the `public` schema through its Data API, which anyone with the project's publishable key can call. moots never uses that API, so every table has row-level security turned on with no policies (`drizzle/0005_enable_row_level_security.sql`): through the API, every table looks empty. The server is unaffected because it connects as the tables' owner, which RLS does not apply to.

**A new table needs the same line** in its migration (`ALTER TABLE "name" ENABLE ROW LEVEL SECURITY;`). `tests/integration/security.test.ts` fails if any table is missing it.

## Tables

### `users`

One row per phone number.

| Column                                                   | Notes                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phone`                                                  | The handle Apple reports: usually E.164, sometimes an Apple ID email. Unique; the user's identity. Stored from the first text.                                                                                                                                                                             |
| `first_name`                                             | Set at the name step. Shown to other users in invites; nothing else about a user is.                                                                                                                                                                                                                       |
| `email`                                                  | Unique. Written only when verified, so an unverified address never blocks its real owner.                                                                                                                                                                                                                  |
| `email_verified_at`                                      |                                                                                                                                                                                                                                                                                                            |
| `onboarding_step`                                        | `awaiting_name`, `awaiting_gender`, `awaiting_gender_preference`, `awaiting_interests` or `active`. Email verification is not a step (see `held_action`); the old `awaiting_email` and `awaiting_verification` rows were moved to `active` by migration 0012.                                              |
| `opted_out_at`                                           | Set means send nothing. Data is kept so they can return.                                                                                                                                                                                                                                                   |
| `skill_level`, `home_area`, `availability`               | Empty until asked for, right before a first match                                                                                                                                                                                                                                                          |
| `line_phone`                                             | Our number this person texts. Every reply is sent from it, so with several Photon lines nobody hears from an unfamiliar number. Null on the shared pool. Updated on each inbound text. See [photon.md](photon.md#lines-why-every-send-names-one).                                                          |
| `pending_request`, `pending_request_at`                  | Something the person asked for before finishing signup, in their words, and when. Brought up when signup completes; ignored after 24 hours; cleared when they file a request or say no.                                                                                                                    |
| `name_changed_at`                                        | When a signed-up user last changed their name. A name can change once a week after signup, since it is in every invite they send. Changes during signup are not recorded or limited.                                                                                                                       |
| `held_action`                                            | JSON. What an unverified user tried to do: a request (its checked details), a yes to an invite, or joining an offered game (`request_id`). Carried out by code when they press the verify button, then cleared.                                                                                            |
| `offered_game_ids`, `offered_games_at`                   | Other people's open games they were just offered instead of filing their own, and when. Shown to the AI as `games_offered` for an hour so a "yeah" can join one; cleared when they join or file. See [decision 0015](decisions/0015-offer-the-game-already-going.md).                                      |
| `restricted_until`, `restricted_at`, `restricted_reason` | Set only by the team through the admin endpoints. While `restricted_until` is in the future, their texts are ignored after one "paused" reply and they are never invited. Lifting clears `restricted_until`; the other two stay as history. See [decision 0012](decisions/0012-team-only-restrictions.md). |
| `interests_poll_id`, `poll_choices`                      | The signup interests poll's message id (taps on any other poll are ignored) and what is selected in it now. Saved 4 seconds after the first tap; later taps update it again.                                                                                                                               |
| `chat_background`                                        | The background preset last set on their chat with moots, so it is set once and again only when `chatBackground` changes. Null until their first text after the feature shipped.                                                                                                                            |
| `gender`, `gender_preference`                            | `male`, `female`, `other` or `undisclosed`; `same` (own gender only) or `any`. Never shown to anyone; only decides who is invited. Null for people who signed up before it was asked: they count as fine with mixed.                                                                                       |

A row with only a phone and `awaiting_name` is someone who texted once and never answered. Counting those gives the drop-off at the first question.

### `user_interests` and `user_other_interests`

`user_interests` holds broad categories (`sports`, `hanging_out`, `studying`, `other`), one row per user and category, indexed because matching asks "who is into sports". The column is still named `activity` from when it held specific activities; migration 0014 converted every row to its category ([decision 0013](decisions/0013-interest-categories-by-poll.md)). `user_other_interests` holds things users named that are not on the list, as typed. Query it to decide what to add next:

```sql
select label, count(*) from user_other_interests group by label order by 2 desc;
```

### `email_verifications`

One row per link sent. Only a SHA-256 hash of the token is stored, so a leaked database cannot be used to verify accounts. Sending a new link sets `expires_at` to now on the user's older unused links.

### `inbound_events`

Inbound one-to-one texts as received from Photon's message stream (the space and the parsed text), keyed by Photon's message id. Messages in group chats are never saved here or anywhere else. The primary key is what makes a replayed delivery a no-op. Also useful for debugging what Photon actually sent.

### `messages`

Every text in and out of every one-to-one thread.

| Column            | Notes                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| `seq`             | Insertion order. Used for ordering, because timestamps can tie when several texts go out together.              |
| `direction`       | `inbound` or `outbound`                                                                                         |
| `kind`            | `user`, `agent` (written by Claude), `template`, `invite`, `nudge` or `admin` (sent by hand with `/admin/send`) |
| `follow_up_level` | 0, 1 or 2                                                                                                       |
| `request_id`      | The request a text is about, when there is one                                                                  |

This table is the agent's conversation history, the audit trail, and the source for reply-rate metrics.

Indexed by `(user_id, seq)` for one person's history, and by `seq` alone for the admin dashboard's feed of the newest texts across everyone.

### `requests`

One row per "I need people for X".

| Column                        | Notes                                                                                                                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spots`                       | How many other people the requester wants                                                                                                                                                            |
| `starts_at`, `location`       |                                                                                                                                                                                                      |
| `activity`, `custom_activity` | An activity from the list, or `other` for an off-list one, named by `custom_activity` ("a jam session").                                                                                             |
| `interest_labels`             | For an off-list activity: the typed interests the content check judged to fit it. People with those are asked first.                                                                                 |
| `only_gender`                 | `male` or `female` when the requester wanted their own gender only: only that gender is invited. Null for a mixed game, which never invites anyone who wants their own gender only. Fixed at filing. |
| `event`                       | A specific game, for watching sports only ("texas vs ou game"). Written into texts: "watching the texas vs ou game". At most 40 characters.                                                          |
| `note`                        | Other specifics for invitees ("tailgating first"), quoted in invites and the group intro as the requester's words. At most 80 characters.                                                            |
| `status`                      | `open`, `filled`, `partial` (some spots), `unfilled` (nobody) or `cancelled`                                                                                                                         |
| `expires_at`                  | When moots stops looking: the start time, but at least 20 minutes after creation                                                                                                                     |
| `group_chat_id`               | Photon's chat id, once the group exists (`simulated:…` on the free plan, where groups are simulated)                                                                                                 |
| `group_line_phone`            | The line the group chat was created on (the requester's). Sends into the chat must name it.                                                                                                          |
| `everyone_asked_at`           | When the requester was told everyone available had been asked. The notice goes out only while this is empty, so it is sent once even across restarts (the provider's send keys live only in memory). |
| `updated_at`                  | When the organizer last edited the plan. The update notice job carries it, so after several quick edits only the latest is sent.                                                                     |

`event` and `note` are cleaned by `cleanRequestText` (`src/domain/requestText.ts`) before saving: one line, no links, phone numbers or email addresses.

A request leaves `open` exactly once. The update that closes it has `where status = 'open'`, so concurrent attempts cannot both succeed.

### `invites`

One row per person asked, unique on request and user.

| Column              | Notes                                                                                                                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wave`              | Which batch they were in                                                                                                                                                                                                                     |
| `added_to_group_at` | When they were put into the request's group chat. Set once, so a retried `group` job never adds someone twice or repeats their join line.                                                                                                    |
| `matched_interest`  | True if they had picked the request's category. False if they were asked whether they would try it, which decides the invite wording and whether a yes adds the activity to their interests. Also measures how often non-matches fill games. |
| `status`            | `sent`, `accepted`, `declined` or `missed` (the request closed before they answered)                                                                                                                                                         |
| `self_joined`       | True when they asked for the same thing and joined this game instead of filing their own (wave 0). Not an invite: not counted toward the daily invite cap.                                                                                   |

The index on `(user_id, sent_at)` serves the daily invite cap.

### `checkins`

One row per person per settled meetup, created when the "did it happen?" text goes out. `attended` is null until they answer. The show-up rate is `attended = true` over rows asked.

### `jobs`

Background and timed work. See [architecture.md](architecture.md#background-work).

| Column                   | Notes                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `kind`, `payload`        | What to do. Shapes are defined in `src/app/jobs.ts`.                               |
| `lock_key`               | Jobs with the same key never run at once                                           |
| `run_at`                 | When it is due                                                                     |
| `attempts`, `last_error` | Failure history                                                                    |
| `locked_at`              | Set while a worker has it. A lock older than 10 minutes is treated as abandoned.   |
| `done_at`, `failed_at`   | Terminal states. A cancelled job has `done_at` set and `last_error = 'cancelled'`. |

Completed jobs are never deleted. See [roadmap.md](roadmap.md) for pruning.

### `flags`

Things that need a person: reports about other users, requests for unsupported activities, agent failures, and jobs that failed permanently. Read them at `GET /admin/flags`.

## Useful queries

```sql
-- Onboarding funnel
select onboarding_step, count(*) from users group by 1;

-- Fill rate
select status, count(*) from requests group by 1;

-- Time to fill
select avg(closed_at - created_at) from requests where status = 'filled';

-- Invite response rate
select status, count(*) from invites group by 1;

-- Repeat requesters within 7 days
select requester_id, count(*) from requests
where created_at > now() - interval '7 days'
group by 1 having count(*) > 1;
```
