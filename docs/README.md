# moots backend docs

Start here. Read in this order if you are new to the codebase.

| Doc                                        | Read it to learn                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| [architecture.md](architecture.md)         | How the code is layered and how a text travels through it                 |
| [message-flows.md](message-flows.md)       | Each user-facing flow, step by step, with example texts                   |
| [agent.md](agent.md)                       | What the AI does, what it may not do, and how to change its behavior      |
| [follow-up-levels.md](follow-up-levels.md) | The 0/1/2 nudge system                                                    |
| [data-model.md](data-model.md)             | Every table and why it exists                                             |
| [linq.md](linq.md)                         | How we talk to Linq, and what is still unconfirmed                        |
| [operations.md](operations.md)             | Running, configuring, deploying and reading the metrics                   |
| [known-issues.md](known-issues.md)         | Risks, open questions and limits of the current design                    |
| [roadmap.md](roadmap.md)                   | What to build next and what was left out on purpose                       |
| [decisions/](decisions/)                   | Short records of the major design decisions and the alternatives rejected |

For day-to-day commands and conventions, see the [project README](../README.md) and [CLAUDE.md](../CLAUDE.md).

## Keeping these current

Update the relevant doc in the same change as the code. In particular:

- A new table or column: `data-model.md`.
- A new tool or a prompt rule: `agent.md`.
- A new flow or a change to what users are texted: `message-flows.md`.
- Anything learned from the Linq sandbox: `linq.md`, and remove the matching entry from `known-issues.md`.
- A decision that someone might later want to reverse: a new file in `decisions/`.
