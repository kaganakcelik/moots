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

| Variable                                                  | Required                  | Notes                                                                                               |
| --------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                |                           | `development` (default), `test` or `production`                                                     |
| `PORT`                                                    |                           | Default 3000                                                                                        |
| `PUBLIC_BASE_URL`                                         | In production             | Verification links are built from it. Use the domain users will see, e.g. `https://go.bemoots.com`. |
| `DATABASE_URL`                                            | In production             | Supabase connection string. Empty uses local PGlite.                                                |
| `ANTHROPIC_API_KEY`                                       | To talk to Claude         |                                                                                                     |
| `AGENT_MODEL`                                             |                           | Default `claude-haiku-5-5`                                                                          |
| `MESSAGING_PROVIDER`                                      |                           | `console` (default) or `linq`                                                                       |
| `LINQ_API_KEY`, `LINQ_FROM_NUMBER`, `LINQ_WEBHOOK_SECRET` | When provider is `linq`   | The number is E.164, e.g. `+15125550000`                                                            |
| `EMAIL_PROVIDER`                                          |                           | `console` (default) or `resend`                                                                     |
| `RESEND_API_KEY`                                          | When provider is `resend` |                                                                                                     |
| `EMAIL_FROM`                                              |                           | Default `moots <verify@bemoots.com>`. The domain must be verified in Resend.                        |
| `ADMIN_TOKEN`                                             | In production             | Bearer token for `/admin`. Use a long random string.                                                |
| `TOS_URL`                                                 |                           | If set, sent once at the end of onboarding                                                          |

The server refuses to start if a required variable is missing, and names every problem in one message.

## First deploy

1. **Supabase.** Create a project. Copy the connection string from Project Settings → Database. Use the transaction pooler string (port 6543); the client is configured for it.
2. **Resend.** Add the `bemoots.com` domain and the DNS records Resend shows. Create an API key.
3. **Verification domain.** Point a subdomain such as `go.bemoots.com` at the host. A link on your own domain is far less likely to look like phishing.
4. **Linq.** Get the API key and number. Run `npm run linq:subscribe -- https://go.bemoots.com` and copy the signing secret it prints into `LINQ_WEBHOOK_SECRET`; it is shown only once. See [linq.md](linq.md).
5. **Host** (Railway or similar). Set the environment variables. Build command `npm ci && npm run build`. Release command `npm run db:migrate`. Start command `npm start`.
6. **Check.** `GET /health` returns `{"ok":true}`. Text the number from a real phone.

### Run one instance

The worker serializes each user's texts in process memory. Two instances could handle two texts from the same user at once. Keep the service at a single instance until the per-key lock is moved into the database; see [known-issues.md](known-issues.md).

## Admin endpoints

Both need `Authorization: Bearer <ADMIN_TOKEN>`.

```
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://go.bemoots.com/admin/metrics
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://go.bemoots.com/admin/flags
```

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
- **Linq.** Pricing unconfirmed. Per-line monthly fee is the likely shape.
- **Resend.** One email per verification attempt.

## Backups

Supabase takes daily backups on paid plans. The data that cannot be recreated is `users`, `user_interests` and `messages`.
