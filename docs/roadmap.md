# Roadmap

What to do next, in order, and what was left out on purpose.

## Now: get it running for real

1. **Run the agent against Claude.** Set `ANTHROPIC_API_KEY`, try `npm run sim`, then `npm run eval`. Fix whatever the first real calls surface and iterate on the prompt until the eval set passes.
2. **Linq sandbox.** Confirm the items in [linq.md](linq.md). Log a real inbound payload and compare.
3. **Deploy.** Follow "First deploy" in [operations.md](operations.md).
4. **Two-phone test.** Onboard two real phones, file a request from one, accept from the other, confirm the group chat appears.
5. **Soft launch to the waitlist.** Watch the funnel, fill rate and flags daily.

## Next: what the first weeks will probably demand

| Item                                                                           | Why                                             | Size   |
| ------------------------------------------------------------------------------ | ----------------------------------------------- | ------ |
| Suspend a user; block two users from matching                                  | Needed before a safety report can be acted on   | Small  |
| Name each group chat                                                           | So a repeat crew gets a fresh chat per meetup   | Small  |
| Admin endpoint to resolve flags and view a user's thread                       | Replaces database queries during support        | Small  |
| Postgres advisory locks in the worker                                          | Removes the single-instance limit               | Small  |
| Seeded requests from a team account                                            | Keeps the product alive while density is low    | Small  |
| Tell a requester who is out there before they ask ("6 hoopers around tonight") | Sets expectations and reduces unfilled requests | Medium |
| Use skill level and area in matching                                           | Better games                                    | Medium |
| Standing preferences ("always ping me for pickleball on weekends")             | Raises response rates                           | Medium |

## Later

- **Scheduled sessions.** A recurring "Greg, Tuesdays 7pm" that people join, alongside on-demand requests. Batches demand when the user base is small.
- **Waitlists.** A yes after a request fills becomes first in line if someone drops.
- **Dropping out.** Let someone who said yes back out, and reopen the spot.
- **Photos.** Read images in messages.
- **Other campuses.** The UT rule lives in one function; the time zone and activity list are config. The email rule would become per-campus.
- **Pruning** old jobs and inbound events.

## Left out on purpose

| Not built                             | Reason                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| A web dashboard                       | Two admin endpoints and SQL are enough until the questions are known                    |
| Multiple server instances             | One handles far more than the current user base                                         |
| A queue service (Redis, SQS)          | A jobs table in Postgres is simpler and durable. Revisit at thousands of jobs a minute. |
| The agent talking in group chats      | Risky and annoying; decided against                                                     |
| Automatic retry of failed agent turns | Unsafe: a turn may already have sent an email or filed a request                        |
| Storing model reasoning between turns | Each turn is rebuilt from the database, which keeps model swaps trivial                 |
| Rate limiting on the webhook          | Requests are signed; unsigned ones are rejected before any work                         |

## How to decide what to build

The product works only if matched people show up and come back. Before building anything, ask which of these it moves:

- **Fill rate:** requests that end with a group.
- **Show-up rate:** check-ins answered "yes".
- **Repeat rate:** users who file or accept again within a week.

If the answer is none of them, it can wait.
