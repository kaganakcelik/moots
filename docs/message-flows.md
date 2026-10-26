# Message flows

Every flow a user can go through, with example texts. Replies marked _(AI)_ are written by Claude and will vary in wording; the rest are fixed templates in `src/app/copy.ts`. The number in brackets is the [follow-up level](follow-up-levels.md).

## 1. Getting started

| #   | Who   | Text                                                                                                                                                                     | What the server does                                                                                                                                   |
| --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | User  | "hey moots" (the prefilled text from bemoots.com)                                                                                                                        | Creates a bare record: phone number and step `awaiting_name`                                                                                           |
| 2   | moots | "hey, i'm moots. what's your name?" _(AI)_ [1]                                                                                                                           |                                                                                                                                                        |
| 3   | User  | "kagan"                                                                                                                                                                  | `set_name` saves the first name; step becomes `awaiting_gender`                                                                                        |
| 4   | moots | "nice to meet you kagan. text me your gender:" then "- male", "- female", "- other", "- rather not say", each on its own line _(AI, fixed text from `set_name`)_ [1]     |                                                                                                                                                        |
| 4b  | User  | "male"                                                                                                                                                                   | `set_gender` saves it; step becomes `awaiting_gender_preference`. "other" or "rather not say" skip to step 5, counted as anyone. Never shown to anyone |
| 4c  | moots | "would you rather do stuff with:" then "- just guys", "- anyone", each on its own line _(AI, fixed text from `set_gender`)_ [1]                                          |                                                                                                                                                        |
| 4d  | User  | "anyone"                                                                                                                                                                 | `set_gender` saves the preference; step becomes `awaiting_interests`                                                                                   |
| 5   | moots | "got it. what are you down for? tap all that apply below, or just text me" _(AI)_, then the poll: **what are you down for?** sports / hanging out / studying / other [1] | The poll is sent by code right after the AI's reply, once                                                                                              |
| 6   | User  | Taps sports and hanging out                                                                                                                                              | Each tap updates `poll_choices`; the first starts a 4-second timer, with the typing bubble showing; no AI                                              |
| 7   | moots | "you're set. whenever you want to do something, just text me, like "need 2 people to hoop at greg tonight." i'll find people and start a group chat." [0]                | 4 seconds after the first tap: categories saved, step becomes `active`. Later taps still update them, quietly                                          |

After step 7 moots says nothing until the user texts or receives an invite. They are in the matching pool already; no email has been asked.

### Verifying the UT email, at the first request or yes

| #   | Who   | Text                                                                                                                          | What the server does                                                                                                                                                                                                                                     |
| --- | ----- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | User  | "need 2 to hoop at greg at 7 tonight" (or "yeah im in" to an invite)                                                          | `create_request` (or `respond_to_invite`) checks everything, finds no verified email, holds the plan (or the yes, without taking a spot) in `users.held_action` and returns `verify_first`. Nothing goes to anyone.                                      |
| 2   | moots | "on it, just need your ut email first so people know you're a student" _(AI)_ [2]                                             |                                                                                                                                                                                                                                                          |
| 3   | User  | "ka123@my.utexas.edu"                                                                                                         | `submit_email` checks the UT rule and emails a link                                                                                                                                                                                                      |
| 4   | moots | "sent a link to ka123@my.utexas.edu, tap it and hit the button" _(AI)_ [2]                                                    |                                                                                                                                                                                                                                                          |
| 5   | User  | Opens the email, taps the link, presses **Verify my email**                                                                   | Marks the email verified and carries out the held action through the normal use case                                                                                                                                                                     |
| 6   | moots | "verified. asking around now for hoops at greg, 7pm tonight." or "verified, you're in. adding you to the group chat now." [0] | Sent by code the moment the button is pressed. If the game filled meanwhile: "verified, but that game filled up before you got in." If the plan no longer works (its time passed): "send it to me again". With nothing held: "verified, you're all set." |

After that they are never asked again. Saying no to an invite never needs an email.

Things that can happen along the way:

- **Non-UT address.** `submit_email` returns `not_ut` and the AI asks for a utexas.edu address.
- **Link not received.** "didn't get it" triggers `resend_verification`. The old link stops working. At most 3 emails per hour.
- **Wrong address.** Texting a different address replaces it and sends a new link.
- **Address already used.** `email_taken`: one address backs one account.
- **Restricted by the team.** Their first text gets "your moots account is paused right now.", later ones nothing, until it ends. STOP still works.
- **Too many texts.** Past 30 in an hour or 100 in a day, moots sends "slow down a sec, that's a lot of texts. try me again in a bit." once and ignores the rest until the window passes. STOP still works.
- **Link expired.** Links last one hour. The page tells them to text "resend".
- **Vague interests.** "sports" maps to nothing, so the AI asks which ones.
- **Both gender answers at once.** "girl, just girls" saves both and skips the second question. A same-gender game only invites that gender; a mixed game never invites anyone who wants their own gender only ([decision 0014](decisions/0014-gender-preference.md)).
- **Typing instead of tapping.** "sports and food" or "idk anything" goes to the AI, which saves the categories with `set_interests` (anything means sports, hanging out and studying). It never asks them to be more specific.
- **Picking "other".** After the usage example: "what's the other thing you're into? just text me." The AI saves what they say as an other interest.
- **Tapping again later.** Updates their categories quietly.
- **No interests.** People moved past the old email step had none. They get the plain invite rather than "it's not on your list", and the AI asks once what they are into when they next text.
- **Asking for something before signing up.** "need 2 for hoops tonight at 7 at greg" as a first text: `save_request_for_later` keeps it on the user's record and the AI carries on with the current step. When `set_interests` finishes signup, its result returns the saved request instead of the usage example, and the AI asks "you're set. still want 2 for hoops at greg tonight at 7?" A yes files it with `create_request`, which clears it; a no clears it with an empty `save_request_for_later`. A saved request older than 24 hours is ignored, since the plan has passed.

### Why the link has a button

University mail systems open every link in incoming email to scan it. If opening the link verified the account, a scanner would verify it before the student saw the email, and anyone could claim someone else's address. So `GET /verify/:token` only shows a page, and `POST` (the button) verifies.

## 2. Asking for people

| #   | Who               | Text                                                                                                                          | What the server does                                                              |
| --- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | Kagan             | "need 3 people to hoop tn"                                                                                                    |                                                                                   |
| 2   | moots             | "what time and where?" _(AI)_ [2]                                                                                             | Nothing is filed until activity, count, time and place are known                  |
| 3   | Kagan             | "7 at greg"                                                                                                                   | `create_request`; the first wave is queued; it stays open until 7pm               |
| 4   | moots             | "on it, asking around now" _(AI)_ [0]                                                                                         |                                                                                   |
| 5   | moots → 5 hoopers | "Kagan needs 3 for hoops at greg, 7pm tonight. you in? (if yes i'll put you in a group chat, so they'll see your number)" [0] | Wave 1                                                                            |
| 6   | Sam               | "im in"                                                                                                                       | `respond_to_invite` takes a spot; a `group` job runs                              |
| 7   | moots → group     | "moots here. kagan and sam: hoops at greg, 7pm tonight. have fun, i'll stay out of the way."                                  | Group chat created at the first yes, with Kagan and Sam                           |
| 8   | moots → Sam       | "you're in, the group chat is coming now" _(AI)_ [0]                                                                          |                                                                                   |
| 9   | moots → 5 more    | (the same invite)                                                                                                             | Wave 2, ten minutes later: spots are still open, so moots keeps asking            |
| 10  | Alex              | "yeah"                                                                                                                        | Takes a spot; the `group` job adds Alex to the chat                               |
| 11  | moots → group     | "alex is in: hoops at greg, 7pm tonight. 1 spot left, still asking around."                                                   | Someone added to a chat cannot see earlier messages, so the line repeats the plan |
| 12  | Jo                | "down"                                                                                                                        | Takes the last spot; the request closes as `filled` and waves stop                |
| 13  | moots → group     | "jo is in: hoops at greg, 7pm tonight. that's everyone, have fun."                                                            | moots says nothing more in the chat                                               |

Variations:

- **A yes after it filled.** "that one already filled, i'll hit you up next time."
- **Someone who said yes texts STOP before joining the chat.** Their spot is freed and moots keeps inviting. If the game had already filled, it reopens: people closed out by the fill can answer again, and the check-in waits for the next close. Someone already in the chat keeps their spot.
- **A late yes while spots are open.** Accepted, however long after the invite, until the start time.
- **Everyone who can be asked has been.** Kagan gets one heads-up: "asked everyone who's around for hoops, 1 in so far. i'll keep looking till 7pm tonight." moots looks again every hour, since people sign up and daily invite limits reset.
- **Start time reached with some spots filled.** The request closes as `partial`. The group chat already exists, so nothing is sent. A smaller game beats none.
- **Start time reached with nobody in.** Kagan gets "no takers for hoops 7pm tonight, sorry. want me to try another time?"
- **Someone else already has it going that day** ("need 2 for hoops tonight at 9" while Sam's hoops at greg at 7 tonight has spots left). Nothing is filed; moots offers Sam's game first: "sam already has hoops going at greg at 7 tonight, want to just join that?". A yes puts them straight into Sam's game and group chat, with the usual join line; it does not count as one of their daily invites. A no ("i want my own at 9") files theirs as normal. Same activity and same day is enough; time and place don't need to match. Only games they could join are offered, earliest filed first. See [decision 0015](decisions/0015-offer-the-game-already-going.md).
- **Something not on the list** ("need 2 for a jam session"). Filed as an off-list activity; people whose typed interests fit (guitar, jamming) are asked first, then everyone else with the "try it" invite. A yes saves it as their interest.
- **A home as the place** ("my apartment", a dorm room). Nothing is filed; moots asks for a public or shared spot, like the rec or a dorm lounge.
- **Something that can't go to other students** (innuendo, drugs, slurs, a hookup). Nothing is filed, moots asks them to put it differently, and the team gets a flag. See "What is checked" below.
- **Few people listed the sport.** They get wave 1 to themselves. From wave 2 on, everyone else is asked whether they would try it (see below).
- **Nobody listed the sport.** Wave 1 goes straight to everyone else, and the AI tells Kagan "nobody's listed pickleball yet, so i'm asking people who might be down to try it."
- **Nobody to ask at all** (no other active users, or all at their daily limit). The request closes on the spot and the AI tells Kagan directly, without sending any invites.
- **Kagan changes the plan** ("actually make it 8 at the rec", "need 3 now"). The same request is edited, so nobody is invited twice or loses an invite from their daily limit. The group chat gets "update from kagan: hoops at the rec, 8pm tonight.", and anyone whose invite is unanswered gets the same line ending "you in?". Notices wait until 8am overnight, and a burst of edits sends only the last. A game that grows reopens; one that shrinks to the people already in closes. Changing the activity itself is a new game: cancel and file again.
- **Someone who is in can't make it** ("i can't make it anymore"). They are taken out of the group chat, the group gets "alex can't make it anymore, so there's 1 spot open again. asking around.", and their spot goes back to the game. A game that had filled reopens and invites resume. Allowed until the game starts.
- **Asking about a game you're in** ("what time again?", "who's coming?"). moots sees every upcoming game each person is in, full or not, and answers from it.
- **Kagan cancels.** This works until the game starts, even after it fills. Once the group chat exists, one message there: "heads up, kagan called off hoops 7pm tonight." Before that, anyone who said yes gets it one-to-one. Nobody is added afterwards.
- **Late at night.** No invites go out between 11pm and 8am. A request for later in the day is filed and the requester is told invites start at 8am. A request that would start before 8am is not filed, and the requester is told why.

### Who gets invited

Someone can be invited to a request only if all of these hold:

- They finished onboarding.
- They have not opted out.
- They are not the requester and have not already been invited to this request.
- They have received fewer than 4 invites in the past 24 hours. Games they joined on their own (see above) don't count.

Among those, the order is:

1. **People who listed the activity**, longest-uninvited first. If any exist, they get wave 1 to themselves, so a spot goes to someone who wants it before anyone else is asked.
2. **Everyone else**, in random order, once those run out. A wave can mix the last matches with the first of everyone else. If nobody listed the activity, wave 1 starts here.

When a watching-sports request names a game, the AI saves it as the request's event and it is written into every text about the request:

> "Zoe needs 3 for watching the texas vs ou game at DKR, saturday at 2:30pm. you in? (if yes i'll put you in a group chat, so they'll see your number)"

Other specifics ("tailgating first", "all levels") go in the note, which invites and the group intro quote as the requester's words: `zoe says: "tailgating first".` Both are one user's words sent to others, so code strips links, phone numbers and email addresses from them and caps the event at 40 characters and the note at 80 (`src/domain/requestText.ts`). Times spell out the weekday ("saturday at 2:30pm").

Everyone else gets a different invite that says why:

> "Kagan needs 2 for pickleball at whitaker, 7pm tonight. it's not on your list, but would you be down to try it? (if yes i'll put you in a group chat, so they'll see your number)"

A yes to that invite adds the activity to their interests, so next time they are a direct match. Code does this in `respondToInvite`, even if the spot has filled by then. A no changes nothing. The rule is in `selectWave` (`src/domain/matching.ts`); the decision is [0008](decisions/0008-fallback-to-everyone-when-matches-run-short.md).

### What is checked before anyone else sees it

A requester's activity name (for off-list activities), location, game name and note, and every user's first name, end up in texts to strangers. Before they are saved, each goes through:

1. **A word and place check in code**: slurs, explicit sexual terms (including dodges like "f4ggot"), and plain homes ("my place", "room 312", street addresses). It ignores ordinary words that merely contain rude ones (Cockrell, the name Dick).
2. **A separate AI check** that judges meaning: innuendo, dating, drugs, private homes, and plans too vague to invite anyone to.

A block means nothing is saved or sent, and a flag goes to the team, except for vague plans, which just get a follow-up question. If the AI check is briefly down, the request or name is held and the person is asked to send it again. See [decision 0010](decisions/0010-content-checks-and-off-list-activities.md).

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
- **Their games.** Games they organized and that have not started are called off for everyone, as if they had cancelled: anyone who said yes is told ("heads up, sam called off hoops 7pm tonight."), and no more invites go out. In games they joined, a spot they had not taken up in the group chat yet is freed; someone already in the chat keeps their spot.
- **Coming back.** Texting moots again opts them back in. The AI is told this text brought them back, so it welcomes them and handles what they wrote, instead of reading its own "you won't hear from me again" and acting on it.

## 5. Group chats

moots is a member of every group it creates. It speaks there only to post the intro, one line each time someone joins, and a called-off notice. Messages people send in group chats are dropped the moment they arrive: moots never stores, reads or answers them (`receiveInbound` in `src/app/inbox.ts`).

On Photon's free plan there are no real group chats: each of those messages is texted to every member one-to-one, marked "test mode" (see [photon.md](photon.md#testing-on-the-free-plan)).
