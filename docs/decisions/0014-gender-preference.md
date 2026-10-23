# 0014: Ask gender and who they want to meet, and never mix someone who asked not to be

**Date:** 2026-10-23.

## Decision

Signup asks one more question, right after the name, as a single iMessage poll: **who do you want to meet up with?** male, anyone / male, guys only / female, anyone / female, girls only / other or rather not say. One tap answers both gender and preference; the option tapped last wins. Other and rather-not-say are always "doesn't matter". Typing works too (`set_gender`), and the same tool changes it later.

Matching (`findCandidates`):

- A request from someone who wants their own gender only is a **same-gender request**: only that gender is invited. Fixed at filing in `requests.only_gender`.
- Any other request is **mixed**: only people fine with mixed are invited.
- So nobody who asked for their own gender ever lands in a mixed group chat, which grows with every yes.

Gender is never shown to anyone, in invites, intros or replies. It only decides who is asked.

Users who signed up before this have no answer and count as fine with mixed. Asking them is deferred.

## Update 2026-10-24: asked in text, as two questions

The poll is gone. iMessage polls cannot be limited to one answer, and people tapped several options. Now, right after the name, the AI sends a fixed question with each option on its own line ("text me your gender:" then - male / - female / - other / - rather not say). Male or female get a second one ("would you rather do stuff with:" just guys or just girls / anyone); other and rather not say skip it and count as anyone. A new step, `awaiting_gender_preference`, sits between them. Matching is unchanged.

## Why

Meeting strangers is the core of moots, and some people, women especially, will only do it with their own gender. Without this they either do not sign up or do not show up.

## Rejected

- **Two questions** (gender, then preference only for male or female). Clearer, but one more step; the combined poll is one tap.
- **A per-game "girls only" override.** Possible later; for now the default is the only setting.
- **Falling back across genders when a same-gender game runs short.** It would break the one promise this makes.

## Cost

Same-gender games draw from a smaller pool and fill slower. People with "own gender only" never see mixed games. One more signup step.
