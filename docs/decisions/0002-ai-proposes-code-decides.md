# 0002: The AI proposes, code decides

**Date:** 2026-10-12

## Decision

Claude understands messages, writes replies and calls tools. Every action with consequences is carried out by code that enforces its own rules: validating the email, choosing who is invited, capping invites, awarding spots, creating group chats, and sending every text to anyone other than the person in the thread.

There is no tool that lets the agent message another user.

## Why

- Users type free text, which can include instructions aimed at the model. If the agent could message others, one successful injection could spam every user from our number.
- Rules like "2 invites per person per day" must hold every time. A model following a prompt holds them most of the time.
- Invites go to people who did not start the conversation. Their wording carries obligations (first name only, the note about shared numbers), so it is a template.

## Rejected

- **Fixed commands only ("IN", "OUT", numbered menus).** Predictable, but the product's pitch is texting naturally.
- **A fully autonomous agent with a send-message tool.** More flexible, and unsafe for the reasons above.

## Cost

Invites and system notices read as templated. The agent's own replies carry the personality.
