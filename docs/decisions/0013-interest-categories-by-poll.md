# 0013: Interests are four broad categories, picked in an iMessage poll

**Date:** 2026-10-21. Changes how interests are stored and matched under [0008](0008-fallback-to-everyone-when-matches-run-short.md); the waves and the "try it" fallback are unchanged.

## Decision

At signup, right after someone gives their name, code sends a native iMessage poll: **sports, hanging out, studying, other**. People tap any number of options. Taps arrive one at a time (selected or unselected, no "done" button), so each tap updates `users.poll_choices`, and the first starts a 4-second timer (`pollSettleMs`; first built as 30 seconds after the last tap, which felt broken). When it fires, the choices are saved, signup finishes and the usage example goes out, all without the AI. Picking "other" also asks what it is. Anyone who types instead gets the same result through the AI and `set_interests`.

Interests are stored as those four categories, not specific activities. Requests stay specific ("hoops at greg"); every activity belongs to one category (`src/domain/activities.ts`), and people who picked a request's category are its matches and get round 1. A yes to a "try it" invite adds the category. Existing interests were converted by migration 0014 (basketball becomes sports, food becomes hanging out).

## Why

- The interests question was the second-biggest drop-off after email. Naming sports one by one is a form; one tap is not.
- With a few dozen users, invites reach nearly everyone anyway, so fine-grained matching bought little.
- The poll still shows new users what moots is for.

## Found while testing

Photon's SDK 12.10.1 dropped every vote: Photon sends vote events without the poll's title, and that version required one. 12.13.0 (2026-10-21) makes it optional, and moots now uses it. Verified on a real phone: taps arrive as `poll_option` events naming the poll's message id, the option and whether it is selected.

## Rejected

- **Keeping specific activities and accepting broad answers.** Smaller change, but still a typed question, which is the friction.
- **A fifth "food & drinks" option.** Hanging out covers it, and four options keep the poll short.
- **Letting the AI send the poll.** Code sends it, at most once, after the AI's reply; the AI still only texts the person it is talking to.

## Cost

A runner who picks sports gets first pick on hoops too. Fine at this size; if invites feel noisy later, yes and no history can sharpen matching. People on phones without iMessage polls (older iOS, Android) see whatever their phone shows for a poll; the AI's line before it says they can just text their answer.
