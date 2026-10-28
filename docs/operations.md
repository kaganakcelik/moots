# Operations

Running, configuring and deploying the server.

## Commands

| Command                          | Does                                                              |
| -------------------------------- | ----------------------------------------------------------------- |
| `npm run dev`                    | Runs the server locally with reload. No accounts needed.          |
| `npm run sim`                    | Text moots from the terminal. Needs a Claude key.                 |
| `npm run check`                  | Typecheck, lint, format check and tests. Run before every commit. |
| `npm test`                       | Tests only                                                        |
| `npm run eval`                   | Runs sample messages through the real model. Costs a little.      |
| `npm run db:generate`            | Creates a migration from schema changes                           |
| `npm run db:migrate`             | Applies migrations to `DATABASE_URL`                              |
| `npm run build` then `npm start` | Production build and run                                          |

## Environment variables

Copy `.env.example` to `.env`. With nothing set, the server runs fully local: an on-disk database in `.data/`, and texts and emails printed to the log.

| Variable                                         | Required                  | Notes                                                                                               |
| ------------------------------------------------ | ------------------------- | --------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                       |                           | `development` (default), `test` or `production`                                                     |
| `PORT`                                           |                           | Default 3000                                                                                        |
| `PUBLIC_BASE_URL`                                | In production             | Verification links are built from it. Use the domain users will see, e.g. `https://go.bemoots.com`. |
| `DATABASE_URL`                                   | In production             | Supabase connection string. Empty uses local PGlite.                                                |
| `ANTHROPIC_API_KEY`                              | To talk to Claude         |                                                                                                     |
| `AGENT_MODEL`                                    |                           | Default `claude-haiku-5-5`                                                                          |
| `MESSAGING_PROVIDER`                             |                           | `console` (default) or `photon`                                                                     |
| `SPECTRUM_PROJECT_ID`, `SPECTRUM_PROJECT_SECRET` | When provider is `photon` | Photon dashboard → your project → Settings                                                          |
| `MOOTS_NUMBER`                                   |                           | The number people text, for the "Back to iMessage" button. Empty on Photon's free plan.             |
| `EMAIL_PROVIDER`                                 |                           | `console` (default) or `resend`                                                                     |
| `RESEND_API_KEY`                                 | When provider is `resend` |                                                                                                     |
| `EMAIL_FROM`                                     |                           | Default `moots <verify@bemoots.com>`. The domain must be verified in Resend.                        |
| `ADMIN_TOKEN`                                    | In production             | Bearer token for `/admin`. Use a long random string.                                                |
| `TOS_URL`                                        |                           | If set, sent once at the end of onboarding                                                          |

The server refuses to start if a required variable is missing, and names every problem in one message.

## Texting moots from a real phone (Photon free plan)

No deploy or tunnel is needed: `npm run dev` on a laptop holds a connection to Photon and receives texts directly.

1. In `.env`, set `MESSAGING_PROVIDER=photon`, `SPECTRUM_PROJECT_ID` and `SPECTRUM_PROJECT_SECRET` (Photon dashboard → project → Settings).
2. In the dashboard's **Users** tab, add every phone that will test (up to 10 on the free plan).
3. Run `npm run dev`, and text the number the dashboard shows for you.

Group chats are simulated on the free plan: each member gets the intro as a one-to-one text marked "test mode". Everything else behaves as in production. Details and fixes for "Target not allowed" are in [photon.md](photon.md#testing-on-the-free-plan).

## First deploy

1. **Supabase.** Create a project. Copy the connection string from Project Settings → Database. Use the transaction pooler string (port 6543); the client is configured for it.
2. **Resend.** Add the `bemoots.com` domain and the DNS records Resend shows. Create an API key.
3. **Verification domain.** Point a subdomain such as `go.bemoots.com` at the host. A link on your own domain is far less likely to look like phishing.
4. **Photon.** Be on the Business plan, so there is a dedicated number and group chats work. Set `MESSAGING_PROVIDER=photon`, the project id and secret, and `MOOTS_NUMBER`. No webhook or public URL is needed for texts: the server holds a connection to Photon. Follow the checklist in [photon.md](photon.md#moving-from-free-shared-number-to-business-dedicated-number) before publishing the number.
5. **Host** (Railway or similar). Set the environment variables. Build command `npm ci && npm run build`. Release command `npm run db:migrate`. Start command `npm start`.
6. **Check.** `GET /health` returns `{"ok":true}`. The startup log shows `photonLines: "dedicated"`. Text the number from a real phone.

### Run one instance

The worker serializes each user's texts in process memory. Two instances could handle two texts from the same user at once. Keep the service at a single instance until the per-key lock is moved into the database; see [known-issues.md](known-issues.md).

## Admin dashboard

Open https://go.bemoots.com/admin in a browser. It asks for a username and password: type anything as the username and `ADMIN_TOKEN` as the password. The browser remembers it until you quit it, so do not log in on a shared computer.

| Page                | Shows                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `/admin`            | Headline numbers, where people are in signup, the latest texts                                         |
| `/admin/users`      | Everyone, newest first, filterable by signup step (e.g. stuck at interests)                            |
| `/admin/users/<id>` | One person: profile, what they asked during signup, their whole conversation, requests, invites, flags |
| `/admin/requests`   | Open requests with who was invited and what each said, then ones that closed in the last two days      |
| `/admin/messages`   | The latest 200 texts across everyone, newest first. Refreshes every 15 seconds.                        |
| `/admin/flags`      | Open flags grouped by person, so the AI filing the same issue several times reads as one               |

The pages only read; nothing on them changes data or sends a text. Everything users typed is escaped, the responses are never cached or indexed, and the content security policy allows no scripts. Without `ADMIN_TOKEN` set, every admin page is a 404. Code: `src/app/dashboard.ts` gathers the data, `src/http/dashboardPages.ts` renders it.

## Admin endpoints

All need `Authorization: Bearer <ADMIN_TOKEN>`. `/admin/flags` answers JSON unless a browser asks for a page.

```
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://go.bemoots.com/admin/metrics
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://go.bemoots.com/admin/flags
```

### Restricting a user

On a user's dashboard page, pick 1 day, 7 days, 30 days or "until lifted", add a reason only the team sees, and press **Restrict**. Press **Lift restriction** to end it early. From a terminal:

```
curl -X POST https://go.bemoots.com/admin/users/<user id>/restrict \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"days":7,"reason":"trolling"}'        # or "days":"indefinite"
curl -X POST https://go.bemoots.com/admin/users/<user id>/unrestrict -H "Authorization: Bearer $ADMIN_TOKEN"
```

Restricting calls off their upcoming games (whoever joined is told) and closes their open invites. Their texts get "your moots account is paused right now." once, then nothing, with no AI. It ends by itself at the end time. See [decision 0012](decisions/0012-team-only-restrictions.md).

### Texting one user by hand

For checking on someone, like a person stuck at signup. It goes through `sendText`, so it is sent from their line, saved in their history (kind `admin`, so the AI sees it if they reply), never nudged, and never sent to someone who opted out. It only texts an existing user, one at a time, up to 500 characters.

```
curl -X POST https://go.bemoots.com/admin/send \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"phone":"+15125551234","body":"hey, did the verification email come through?"}'
```

It returns `{"ok":true}`, or 404 `unknown_user`, 409 `opted_out`, or 400 `invalid_body`. The same text to the same person within a minute is sent once, so a retried command does not double-text.

For someone stuck on the interests step, add `"interests_poll":true` to follow the text with a fresh interests poll. It replaces their old poll (taps on that stop counting) and is not nudged either. It is refused with 409 `not_awaiting_interests`, sending nothing, for anyone on another step.

### Reading the metrics

| Field                                                         | Tells you                                                      |
| ------------------------------------------------------------- | -------------------------------------------------------------- |
| `users.total` vs `verified` vs `onboarded`                    | Where people drop out of onboarding                            |
| `users.optedOut`                                              | A rising number means too many texts                           |
| `requests.filled` and `partial` over all closed requests      | Fill rate. The number that matters most.                       |
| `requests.unfilled`                                           | Demand you could not meet. Look at which activities and times. |
| `invites.accepted` over `sent + accepted + declined + missed` | How often an invite gets a yes                                 |
| `invites.missed`                                              | People who never answered                                      |
| `checkins.attended` over `asked`                              | Show-up rate                                                   |
| `openFlags`                                                   | Items waiting for a person                                     |

For anything more specific, query the database directly. [data-model.md](data-model.md#useful-queries) has starting points.

### Flags

Check them daily. Each has a `reason`:

| Reason                                              | Meaning                                           | Do                                                       |
| --------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| Written by the AI, e.g. "report about another user" | A user raised something                           | Read it and act. This is the safety channel.             |
| "agent failure"                                     | A turn errored and the user got the fallback text | Check the logs and the API status                        |
| "job failed permanently: …"                         | A job failed 5 times                              | The detail has the stack trace. Often a provider outage. |

There is no endpoint to resolve a flag yet. Set `resolved_at` in the database.

## Logs

Structured JSON, one line per event. Useful messages to search for:

| Message                           | Meaning                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| `tool executed`                   | The AI called a tool. Includes the user, tool and result.                                         |
| `agent round trip`                | One Claude API call, with token counts. `cachedTokens` shows whether the prompt cache is working. |
| `agent turn failed`               | The fallback text was sent                                                                        |
| `job failed`                      | With the attempt number and error                                                                 |
| `send suppressed: user opted out` | A text was not sent because the user opted out                                                    |

## Costs to watch

- **Claude.** Per-message cost is small on Haiku. Watch `inputTokens` in the logs; it grows with the conversation history limit (`agentHistoryLimit`).
- **Photon.** Free for testing (10 users, no group chats). Business is $250 per dedicated line per month, and auto-scale adds lines as traffic grows: about 400–500 active users per line is Photon's guidance. Watch the line count in the dashboard.
- **Resend.** One email per verification attempt.

## Backups

Supabase takes daily backups on paid plans. The data that cannot be recreated is `users`, `user_interests` and `messages`.
