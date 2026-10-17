# Roadmap

What to do next, in order, and what was left out on purpose.

## Now: get it running for real

1. ~~Run the agent against Claude.~~ Done 2026-10-13; the eval set passes.
2. **Photon free plan.** Text moots from real phones ([operations.md](operations.md#texting-moots-from-a-real-phone-photon-free-plan)) and work through "To confirm" in [photon.md](photon.md#to-confirm), starting with whether texts sent while the server is down are replayed.
3. **Fix what the simulator stress test found (2026-10-13).**
   - ~~Once a game fills, moots can't see it.~~ Done 2026-10-17: the AI sees every upcoming game a person is in; organizers can cancel until the start, players can drop out (`leave_game`), and the spot reopens.
   - ~~Requests close 25–45 minutes after filing.~~ Done 2026-10-15: requests stay open until the start, and the group chat grows as people say yes ([decision 0009](decisions/0009-rolling-group-chat.md)).
   - ~~A yes after a request filled is answered "i don't see an open invite" and flagged.~~ Done 2026-10-15: the AI is shown recently closed invites and says it filled.
   - ~~Changing a request re-invites the same people.~~ Done 2026-10-17: `update_request` edits the same request and tells everyone involved.
   - ~~Coming back after STOP is unreliable.~~ Done 2026-10-17: the AI is told when a text brings someone back.
   - ~~A requester who texts STOP leaves their game running.~~ Done 2026-10-17: their upcoming games are called off and anyone in them is told.
   - ~~A request made during onboarding is dropped.~~ Done 2026-10-17: it is saved and brought back when signup finishes.
   - Rapid-fire texts each get their own reply.
4. **Upgrade Photon to Business and deploy.** Follow the checklist in [photon.md](photon.md#moving-from-free-shared-number-to-business-dedicated-number), then "First deploy" in [operations.md](operations.md).
5. **Two-phone test.** Onboard two real phones, file a request from one, accept from the other, confirm a real group chat appears.
6. **Soft launch to the waitlist.** Watch the funnel, fill rate and flags daily.

## Next: what the first weeks will probably demand

| Item                                                                           | Why                                             | Size   |
| ------------------------------------------------------------------------------ | ----------------------------------------------- | ------ |
| Suspend a user; block two users from matching                                  | Needed before a safety report can be acted on   | Small  |
| Name each group chat                                                           | So a repeat crew gets a fresh chat per meetup   | Small  |
| Debounce bursts of texts into one turn                                         | Photon's top recommendation; stress-test item   | Medium |
| Share moots' contact card after the first exchange                             | Removes Apple's "Report Junk" banner for good   | Small  |
| Admin endpoint to resolve flags and view a user's thread                       | Replaces database queries during support        | Small  |
| Postgres advisory locks in the worker                                          | Removes the single-instance limit               | Small  |
| Seeded requests from a team account                                            | Keeps the product alive while density is low    | Small  |
| Tell a requester who is out there before they ask ("6 hoopers around tonight") | Sets expectations and reduces unfilled requests | Medium |
| Use skill level and area in matching                                           | Better games                                    | Medium |
| Standing preferences ("always ping me for pickleball on weekends")             | Raises response rates                           | Medium |

## Later

- **Scheduled sessions.** A recurring "Greg, Tuesdays 7pm" that people join, alongside on-demand requests. Batches demand when the user base is small.
- **Waitlists.** A yes after a request fills becomes first in line if someone drops.
- **Photos.** Read images in messages.
- **Other campuses.** The UT rule lives in one function; the time zone and activity list are config. The email rule would become per-campus.
- **Pruning** old jobs and inbound events.
- **Several Photon lines.** When auto-scale adds a second number, hand out a line per signup from Photon's `lines/route` endpoint instead of one fixed number on bemoots.com. Replies already follow each person's line.

## Left out on purpose

| Not built                             | Reason                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| A web dashboard                       | Two admin endpoints and SQL are enough until the questions are known                    |
| Multiple server instances             | One handles far more than the current user base                                         |
| A queue service (Redis, SQS)          | A jobs table in Postgres is simpler and durable. Revisit at thousands of jobs a minute. |
| The agent talking in group chats      | Risky and annoying; decided against                                                     |
| Automatic retry of failed agent turns | Unsafe: a turn may already have sent an email or filed a request                        |
| Storing model reasoning between turns | Each turn is rebuilt from the database, which keeps model swaps trivial                 |
| A public inbound endpoint             | Texts arrive over the connection to Photon, so there is nothing to sign or rate-limit   |

## How to decide what to build

The product works only if matched people show up and come back. Before building anything, ask which of these it moves:

- **Fill rate:** requests that end with a group.
- **Show-up rate:** check-ins answered "yes".
- **Repeat rate:** users who file or accept again within a week.

If the answer is none of them, it can wait.
