# Follow-up levels

Every text moots sends carries a level that says whether to nudge if the person does not reply.

| Level | Meaning               | Example                              | Nudge after      |
| ----- | --------------------- | ------------------------------------ | ---------------- |
| 0     | No reply needed       | "done, you're out of tonight's game" | Never            |
| 1     | Reply wanted, no rush | "what's your ut email?"              | 6 hours          |
| 2     | Reply wanted soon     | "what time and where tonight?"       | About 15 minutes |

## Who sets the level

- **AI replies:** Claude chooses, because it knows whether it just asked a question and how urgent it is. The level applies to the last text of the reply.
- **Templates:** fixed in code. The post-meetup check-in is level 1. Everything else is 0, including the text sent when someone verifies.
- **Invites to other users:** always 0. If someone does not answer, the next wave goes out. Nudging people about a game they did not ask for gets the number blocked.

## The rules

1. **A reply cancels the nudge.** Any inbound text from the user cancels their pending nudge.
2. **One pending nudge per person.** A new outbound text replaces the nudge for the previous one. Nobody is nudged about two things.
3. **One nudge per text.** A nudge is itself sent at level 0, whatever level the AI gives it. If they ignore the nudge, moots drops it.
4. **No nudges overnight.** A nudge due between 11pm and 8am Central is held until 8am. A text sent at 9pm at level 1 is due at 3am and goes out at 8am.
5. **Level 2 shrinks to fit a deadline.** If the user has a request or invite closing soon, level 2 waits a quarter of the time left when that is shorter than 15 minutes, with a floor of 3 minutes.
6. **No nudge past the deadline.** If the nudge would land at or after the closing time, none is scheduled.
7. **Still relevant when it fires.** The nudge only sends if that text is still the newest message in the thread and the user has not opted out.
8. **The AI can decline.** A nudge turn runs the agent, which can return no messages if nudging would be pointless.

## Where it lives

| Piece                                          | File                      |
| ---------------------------------------------- | ------------------------- |
| Level to time, quiet hours, deadline shrinking | `src/domain/followUp.ts`  |
| Scheduling and cancelling on send              | `src/app/outbox.ts`       |
| Cancelling on reply; running the nudge         | `src/app/conversation.ts` |
| The delays and quiet hours                     | `src/config/constants.ts` |
| Guidance to the AI on choosing a level         | `src/agent/prompt.ts`     |

## Changing the timing

Edit `nudgeDelayLevel1Ms`, `nudgeDelayLevel2Ms`, `nudgeMinDelayMs`, `quietHoursStart` and `quietHoursEnd` in `src/config/constants.ts`. The tests in `tests/unit/domain.test.ts` and `tests/integration/conversation.test.ts` state the current behavior and will need the same update.

## Adding a level

The type is `FollowUpLevel = 0 | 1 | 2` in `src/domain/types.ts`. Adding a level 3 means extending that type, the `send_reply` schema in `src/adapters/anthropic/agent.ts`, the delay in `nudgeTime`, and the description in the prompt. The compiler will point at the first three.
