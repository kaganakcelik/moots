# The agent

The agent is Claude, called once per turn. It reads what a user wrote, decides what to do, and writes the reply. This doc covers what it is given, what it can do, and how to change it.

| Piece                               | File                              |
| ----------------------------------- | --------------------------------- |
| System prompt and per-turn message  | `src/agent/prompt.ts`             |
| Tool definitions (the contract)     | `src/agent/tools.ts`              |
| Tool execution (the consequences)   | `src/app/tools.ts`                |
| What the agent is told about a user | `src/app/agentContext.ts`         |
| The Claude API loop                 | `src/adapters/anthropic/agent.ts` |

## What a turn looks like

The agent has no memory. Each turn it receives one message containing:

- **The current time**, in Central, with the UTC offset. This is how it turns "tn at 7" into a timestamp.
- **State**: the user's profile, every upcoming game they are in (`my_games`, as organizer or player, still looking or full), their unanswered invites, invites that closed before they answered (last 24 hours), and their pending check-ins, as JSON read fresh from the database.
- **Recent messages**: the last 20 texts in the thread.
- **The trigger**: either the user's new text, or a note that they have gone quiet and a nudge is due. A text that brought someone back after STOP carries a `<returning>` note, so the AI welcomes them instead of acting on its own earlier "you won't hear from me again".

It may call tools, reads their results, and ends the turn by calling `send_reply`:

```json
{ "messages": ["on it, asking around now"], "follow_up_level": 0 }
```

`send_reply` is a tool handled inside the Claude adapter; the application never sees it. An empty `messages` list means "say nothing", which is a valid answer to a nudge turn.

Two guards sit around it:

- **A reply sent alongside other tool calls is refused.** It was written before those tools had results, so it could claim something that then failed. The model gets the results and writes the reply again.
- **Plain text without `send_reply` is still sent.** The level defaults to 1 if the text ends in a question mark and 0 otherwise, and a warning is logged.

### Why the reply is a tool

The first version asked for the reply as structured output (a JSON schema on the final message). On Haiku that made the model skip its tools and go straight to the answer in about a third of the sample cases, telling users "you're opted out" or "i've passed it to the team" when nothing had been called. Moving the reply into the same channel as the other tools, and telling the model plainly never to claim an action without a tool result, took the sample set from 11 of 17 to 17 of 17.

## Tools

| Tool                     | Does                                                                      | Enforced by code                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `set_name`               | Saves a first name                                                        | Keeps the first word, letters only                                                                                                          |
| `submit_email`           | Emails a verification link (at the first request or yes, or any time)     | UT rule, one address per account, 3 emails an hour                                                                                          |
| `resend_verification`    | Sends a fresh link                                                        | Same limits; old link is killed                                                                                                             |
| `set_interests`          | Replaces the user's interests                                             | Email must be verified; activities must be from the list                                                                                    |
| `save_request_for_later` | Keeps something asked for before signup finishes                          | Only before signup is complete; 200 characters; an empty string forgets it                                                                  |
| `create_request`         | Starts looking for people                                                 | Onboarding complete, 1 to 10 people, sane time, 2 open requests max, 5 filed a day; offers a game already going first (`file_anyway` skips) |
| `cancel_request`         | Calls off a game the user organized                                       | Must be theirs, looking or full, and not yet started                                                                                        |
| `update_request`         | Changes time, place, game name, note or size of a game the user organized | Same request, so nobody is re-invited; same time and content checks as a new request; size can't drop below who's in; activity can't change |
| `leave_game`             | Takes the user out of a game they said yes to                             | Not their own game, not yet started; removes them from the chat, tells the group, reopens the spot                                          |
| `respond_to_invite`      | Records a yes or no                                                       | A yes only gets a spot if one is left                                                                                                       |
| `join_game`              | Joins someone else's open game it was offered                             | Same spot check as a yes; not their own, not started, gender rule; held until verified; not counted as an invite                            |
| `report_checkin`         | Records whether they attended                                             | Must have been asked                                                                                                                        |
| `update_profile`         | Saves skill level, area, availability, name fix                           | Length limits; name checked like `set_name`, once a week after signup                                                                       |
| `opt_out`                | Stops all texts                                                           |                                                                                                                                             |
| `flag_for_human`         | Hands something to the team                                               |                                                                                                                                             |

Every tool returns a small result object (`{ ok: true, ... }` or `{ ok: false, reason: '...' }`). The agent reads it and explains the outcome in its own words. This is why use cases return results for expected failures instead of throwing.

## What the agent cannot do

- **Text anyone else.** There is no such tool. Invites are sent by code from a template.
- **Verify an email.** Only the button on the verification page does that.
- **Choose who is invited or who gets a spot.**
- **Restrict anyone.** Only the team can, through the admin endpoints. A restricted user's texts never reach the AI.
- **Bypass a rule.** Tool input is validated against a schema, then checked again by the use case. An invented tool name returns `unknown_tool`.

These limits are the defence against prompt injection. A user can type anything, including instructions aimed at the model. The worst a successful injection can do is act as that one user through the tools above.

## The prompt

The system prompt is a single fixed string, so the API can cache it. **Do not put anything that changes into `SYSTEM_PROMPT`** (a date, a user's name): it would silently defeat the cache. Changing things belong in `renderTurn`. A unit test checks for dates in the prompt.

The prompt explains reasons, not just rules ("a needless nudge makes people block the number"), because the model applies a rule better when it knows what the rule is for.

The activity list in the prompt and in the tool schemas is generated from `src/domain/activities.ts`. Add an activity there and both update.

`create_request` takes two optional fields that other users will read. `event` is the specific game for watching sports ("texas vs ou game"), written into texts as "watching the texas vs ou game"; code drops it for other activities. `note` holds other specifics (level, what to bring) and is quoted as the requester's words. The prompt asks for a few words and no links, prices or contact details; code strips those anyway. Requests in the turn state include both, so the AI can answer "which game is it?".

For the person's own open requests, the state lists `who_is_in` (first names) and `group_chat_started`, so "who's coming?" is answered correctly and the AI never promises to text them when the chat starts after it already has. An eval case covers it.

The turn state also has `closed_invites`: this person's invites from the last 24 hours to someone else's plan that ended before they answered, each with `from` and `ended` (`filled`, `started` or `called_off`). Without it, a late "yeah" to a game that had filled looked like a reply to nothing, and the AI flagged it. Now it answers "sam's game filled up, i'll hit you up next time", and an eval case checks that. It is at most 4 entries, since nobody gets more than 4 invites a day.

The profile in the turn state has `request_from_signup`: what the person asked for before finishing signup, saved with `save_request_for_later`, shown for 24 hours. When `set_interests` completes signup with one saved, its result tells the AI to ask whether they still want it instead of sending the usage example. Without this, "need 2 for hoops tonight" as a first text was lost once onboarding started. Two eval cases cover it.

**Gender, asked in text first.** `set_name`'s result hands the AI the gender question as fixed text, one option per line, to send as written; a model left to word it merged the lines. `set_gender` saves the answer; for male or female with no preference yet its result hands over the second question the same way (just guys or girls / anyone), and the step is `awaiting_gender_preference`. Other and rather not say are always mixed and skip it. Once the gender part is done, code sends the interests poll under the AI's reply. The turn state shows the person's own `gender` and `gender_preference`; the prompt says never to mention anyone's gender to anyone else and never to press someone to share ([decision 0014](decisions/0014-gender-preference.md)).

**Interests are categories, asked by poll.** After `set_name` at signup, code sends an iMessage poll (sports, hanging out, studying, other) below the AI's reply; the AI's line points at it and must not list activities itself. Taps are handled by code (`src/app/interestsPoll.ts`) and never start a turn. `set_interests` takes `categories` plus free-text `other`, for people who type; "idk" or "anything" means sports, hanging out and studying, with no follow-up question. When a request goes to people who never picked its category, the `create_request` result carries an instruction to say so; left to infer it from the counts, the model skipped it in about half of runs ([decision 0013](decisions/0013-interest-categories-by-poll.md)).

**Joining a game already going.** `create_request` returns `similar_game_open` when someone else has the same activity going that day with spots left, with `games` (earliest filed first) and an instruction to offer the first one in one line. The ids are saved on the user for an hour and shown on later turns as `games_offered`, so a "yeah" on the next text can call `join_game`. Turning it down calls `create_request` again with `file_anyway: true`. Eval cases cover the offer, the yes and the no ([decision 0015](decisions/0015-offer-the-game-already-going.md)).

**Verification at the first request or yes.** Signup asks no email. `create_request`, `respond_to_invite` (yes) and `join_game` return `verify_first` for an unverified user, after holding what they asked in `users.held_action`. The turn state shows it as `profile.held_until_verified`. The prompt says to ask for their UT email in one line, never claim to be asking around or that they are in, and not to call the tool again: code carries the held action out when they press the verify button and texts them the outcome ([decision 0011](decisions/0011-verify-email-at-first-commitment.md)). Eval cases cover the request, the yes, and an email given for a held request.

**Limits on one person.** Every text is a paid AI call, so `handleInbound` stops calling the AI for someone past 30 texts in a rolling hour or 100 in a day (`maxInboundTextsPerHour`, `maxInboundTextsPerDay`). The first text over gets the fixed `SLOW_DOWN` reply; later ones get nothing until the window rolls on. Texts are still saved, and STOP is checked first, so opting out always works. Separately, `create_request` refuses a sixth request in 24 hours, cancelled ones included (`too_many_requests`), because filing and cancelling over and over spends other people's daily invites. It is checked before the content checks so a refused request costs no AI call.

**Off-list activities and content checks.** `create_request` accepts activity `other` with `custom_activity` ("a jam session") when what someone wants is genuinely not on the list. Code checks the name, location, game name and note before saving, with a word and place check and then a separate AI check (`src/app/moderation.ts`). It can return `not_allowed` (with `field` and `problem`: `inappropriate`, `private_place` or `not_an_activity`) or `check_unavailable`, and the prompt says how to answer each. `set_name` and `update_profile` check names the same way, with a stricter word check that also catches slurs hidden inside a name or spelled as sound-alikes ("Negus", "GigaN166a"). After signup a name can change once a week (`name_change_too_soon`), because a troll renamed himself three times in a minute to get an offensive name through. The chat AI is also told what moots won't arrange, but the code checks are what enforce it.

Each open invite in the turn state carries `on_their_list`. When it is false, the person never listed that activity and was asked whether they would try it; the prompt tells the AI to explain that if asked. A yes adds the activity to their interests, which code does, not the AI. `create_request` returns `interestedPeople` alongside `eligiblePeople`, so the AI can say "nobody's listed pickleball yet, so i'm asking people who might be down to try it".

iMessage tapbacks reach the agent as text, written by the Photon adapter: `(reacted 👍 to "Sam needs 2 for hoops…")`. The prompt says 👍 or ❤️ on an invite is a yes, 👎 is a no, and other reactions are not answers. An eval case covers the thumbs-up. Tapbacks on anything other than an invite never reach the AI; code drops them first (`handleInbound`).

`create_request` refuses a repeat: the same activity starting within 30 minutes of a request the person already has going (open or filled) returns `duplicate_request` with the existing one, and the prompt tells the AI to say it is already on. An eval case covers it.

Rarely the model stops for a tool without writing a tool call. The adapter then asks it to finish with `send_reply` instead of sending an empty message, which the API rejects.

## The model

Set by `AGENT_MODEL`. The default is `claude-haiku-5-5`: the work is short texts and simple tools, replies need to be fast, and it costs about 40 times less than Opus. `claude-sonnet-5-5` is the step up if Haiku misreads too much.

Requests run at medium effort.

## Checking the agent's behavior

`npm run eval` runs realistic texts through the real model and checks which tools it called (`evals/cases.ts`). Use it to:

- Compare models: `AGENT_MODEL=claude-sonnet-5-5 npm run eval`.
- Check a prompt change did not break something else.
- Capture a misread from production as a new case, then fix the prompt until it passes.

It calls the Claude API, so it costs a small amount per run. It is not part of `npm run check`.

`npm run sim` is the hands-on equivalent: text moots from the terminal as any number of phones.

## Changing the agent

| To                                   | Do                                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adjust tone or a decision rule       | Edit `SYSTEM_PROMPT`, add an eval case, run `npm run eval`                                                                                                                      |
| Give it a new ability                | Add the tool to `src/agent/tools.ts`, add its handler in `src/app/tools.ts` (the type system requires both), describe when to use it in the prompt, add a test and an eval case |
| Tell it something new about the user | Add the field in `src/app/agentContext.ts`                                                                                                                                      |
| Take an ability away                 | Remove the tool from both files. The compiler finds the rest.                                                                                                                   |

## When the agent fails

If the API errors, times out, refuses, or returns something unusable, `handleInbound` sends "my bad, something broke on my end. try that again in a sec?", creates a flag, and completes the job. It does not retry the turn automatically, because a turn can have side effects (an email sent, a request filed) and replaying it could repeat them.

A nudge turn that fails is skipped silently.
