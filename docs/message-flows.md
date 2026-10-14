# Message flows

Every flow a user can go through, with example texts. Replies marked _(AI)_ are written by Claude and will vary in wording; the rest are fixed templates in `src/app/copy.ts`. The number in brackets is the [follow-up level](follow-up-levels.md).

## 1. Getting started

| #   | Who   | Text                                                                                                                                                      | What the server does                                                                                          |
| --- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1   | User  | "hey moots" (the prefilled text from bemoots.com)                                                                                                         | Creates a bare record: phone number and step `awaiting_name`                                                  |
| 2   | moots | "hey, i'm moots. what's your name?" _(AI)_ [1]                                                                                                            |                                                                                                               |
| 3   | User  | "kagan"                                                                                                                                                   | `set_name` saves the first name; step becomes `awaiting_email`                                                |
| 4   | moots | "nice to meet you kagan. what's your ut email?" _(AI)_ [1]                                                                                                |                                                                                                               |
| 5   | User  | "ka123@my.utexas.edu"                                                                                                                                     | `submit_email` checks the UT rule and emails a link; step becomes `awaiting_verification`                     |
| 6   | moots | "sent you a link, tap it and you're in" _(AI)_ [2]                                                                                                        |                                                                                                               |
| 7   | User  | Opens the email, taps the link, presses **Verify my email**                                                                                               | Marks the email verified; step becomes `awaiting_interests`                                                   |
| 8   | moots | "verified, kagan. what are you down for? hoops, pickleball, soccer, the gym, a run, food, or anything else" [1]                                           | Sent by code the moment the button is pressed                                                                 |
| 9   | User  | "i like to run and hoop, also chess and knitting"                                                                                                         | `set_interests` saves running, basketball and chess, and knitting as an other interest; step becomes `active` |
| 10  | moots | "you're set. whenever you want to do something, just text me, like "need 2 people to hoop at greg tonight." i'll find people and start a group chat." [0] |                                                                                                               |

After step 10 moots says nothing until the user texts or receives an invite.

Things that can happen along the way:

- **Non-UT address.** `submit_email` returns `not_ut` and the AI asks for a utexas.edu address.
- **Link not received.** "didn't get it" triggers `resend_verification`. The old link stops working. At most 3 emails per hour.
- **Wrong address.** Texting a different address replaces it and sends a new link.
- **Address already used.** `email_taken`: one address backs one account.
- **Link expired.** Links last one hour. The page tells them to text "resend".
- **Vague interests.** "sports" maps to nothing, so the AI asks which ones.

### Why the link has a button

University mail systems open every link in incoming email to scan it. If opening the link verified the account, a scanner would verify it before the student saw the email, and anyone could claim someone else's address. So `GET /verify/:token` only shows a page, and `POST` (the button) verifies.

## 2. Asking for people

| #   | Who               | Text                                                                                                                          | What the server does                                                |
| --- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1   | Kagan             | "need 2 people to hoop tn"                                                                                                    |                                                                     |
| 2   | moots             | "what time and where?" _(AI)_ [2]                                                                                             | Nothing is filed until activity, count, time and place are known    |
| 3   | Kagan             | "7 at greg"                                                                                                                   | `create_request`; the first wave is queued                          |
| 4   | moots             | "on it, asking around now" _(AI)_ [0]                                                                                         |                                                                     |
| 5   | moots → 5 hoopers | "Kagan needs 2 for hoops at greg, 7pm tonight. you in? (if yes i'll put you in a group chat, so they'll see your number)" [0] | Wave 1                                                              |
| 6   | Sam               | "im in"                                                                                                                       | `respond_to_invite` takes a spot                                    |
| 7   | moots → Sam       | "you're in. i'll start the group chat once it comes together" _(AI)_ [0]                                                      |                                                                     |
| 8   | moots → Kagan     | "sam's in for hoops. 1 more to go." [0]                                                                                       |                                                                     |
| 9   | Alex              | "yeah"                                                                                                                        | Takes the last spot; a `settle` job runs                            |
| 10  | moots → group     | "moots here. kagan, sam and alex: hoops at greg, 7pm tonight. have fun, i'll stay out of the way."                            | Group chat created with all three; moots is silent in it afterwards |

Variations:

- **Not enough yeses in wave 1.** Ten minutes later wave 2 invites the next 5, and so on.
- **A yes after it filled.** "that one already filled, i'll hit you up next time."
- **Everyone has been asked.** The request settles 15 minutes after the last wave instead of waiting for the start time.
- **Some but not all spots filled.** A group is created with whoever said yes. A smaller game beats none.
- **Nobody said yes.** Kagan gets "no takers for hoops 7pm tonight, sorry. want me to try another time?"
- **Few people listed the sport.** They get wave 1 to themselves. From wave 2 on, everyone else is asked whether they would try it (see below).
- **Nobody listed the sport.** Wave 1 goes straight to everyone else, and the AI tells Kagan "nobody's listed pickleball yet, so i'm asking people who might be down to try it."
- **Nobody to ask at all** (no other active users, or all at their daily limit). The request closes on the spot and the AI tells Kagan directly, without sending any invites.
- **Kagan cancels.** People who had said yes get "heads up, kagan called off hoops 7pm tonight."
- **Late at night.** No invites go out between 11pm and 8am. A request for later in the day is filed and the requester is told invites start at 8am. A request that would start before 8am is not filed, and the requester is told why.

### Who gets invited

Someone can be invited to a request only if all of these hold:

- They finished onboarding.
- They have not opted out.
- They are not the requester and have not already been invited to this request.
- They have received fewer than 2 invites in the past 24 hours.

Among those, the order is:

1. **People who listed the activity**, longest-uninvited first. If any exist, they get wave 1 to themselves, so a spot goes to someone who wants it before anyone else is asked.
2. **Everyone else**, in random order, once those run out. A wave can mix the last matches with the first of everyone else. If nobody listed the activity, wave 1 starts here.

Everyone else gets a different invite that says why:

> "Kagan needs 2 for pickleball at whitaker, 7pm tonight. it's not on your list, but would you be down to try it? (if yes i'll put you in a group chat, so they'll see your number)"

A yes to that invite adds the activity to their interests, so next time they are a direct match. Code does this in `respondToInvite`, even if the spot has filled by then. A no changes nothing. The rule is in `selectWave` (`src/domain/matching.ts`); the decision is [0008](decisions/0008-fallback-to-everyone-when-matches-run-short.md).

### Limits on a requester

- Up to 2 open requests at a time.
- 1 to 10 people per request.
- Start time between now and 7 days out.

## 3. After the meetup

Two hours after the start time, everyone who was in the group gets a one-to-one text:

| Who   | Text                                                       |
| ----- | ---------------------------------------------------------- |
| moots | "did hoops at greg end up happening? did you make it?" [1] |
| User  | "yeah it was fun"                                          |
| moots | "nice. text me whenever you want the next one" _(AI)_ [0]  |

`report_checkin` records the answer. These answers are the only show-up data the product has.

## 4. Stopping

- The words **stop**, **stopall**, **unsubscribe**, **quit** or **end** on their own are handled by code before the AI sees them. The user gets "done, you won't hear from me again. text me anytime to come back."
- A clear request in other words ("pls stop texting me") is handled by the AI through `opt_out`.
- An opted-out user receives nothing: no invites, no nudges, no check-ins.
- Texting moots again opts them back in.

## 5. Group chats

moots is a member of every group it creates and stays silent after the intro. Messages in group chats are ignored by the server.
