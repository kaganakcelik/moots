# 0006: Claude Haiku as the default model

**Date:** 2026-10-12

## Decision

The agent runs on `claude-haiku-5-5` by default. The model is a single environment variable, `AGENT_MODEL`.

## Why

- Each turn is a short text, a handful of simple tools and a one-line reply.
- Replies need to feel instant in a text thread.
- Haiku costs roughly 40 times less than Opus per token.
- A misread is cheap: code enforces the rules, so the usual consequence is a clarifying question.

## Rejected

- **Opus.** More capable than the task needs, slower, and far more expensive per message.
- **Sonnet as the default.** The fallback if Haiku misreads too often.

## How to revisit

Run `npm run eval` on both models and compare pass rates. Switch if Haiku fails cases that matter and prompt changes do not fix them.
