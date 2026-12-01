# Prompts

The prompts that started each phase of Project Pocket, kept unchanged so the work stays
reproducible and the grading can see how the agent was instructed. Later tasks were given in chat,
following the task loop in `AGENTS.md` §7 and, since 2026-12-01, the `/task` command
(`docs/HARNESS.md`). Their outcome is recorded in `docs/DEVLOG.md`.

| File                                   | Phase                                        | Result                          |
| -------------------------------------- | -------------------------------------------- | ------------------------------- |
| [`01-scaffold.md`](01-scaffold.md)     | M0: turn the mockup into a monorepo scaffold | scaffold, CI, docs (2026-10-22) |
| [`02-kickoff-m1.md`](02-kickoff-m1.md) | Product vision and M1: save pages locally    | extension M1 (2026-10-22)       |

Both prompts point the agent to `AGENTS.md` first. `AGENTS.md` has grown since then (task loop,
safety rules, commands); the version history in Git shows each change.
