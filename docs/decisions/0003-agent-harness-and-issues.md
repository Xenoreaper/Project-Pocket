# ADR 0003 — Agent harness, GitHub Issues as the plan, humans approve and merge

- **Status:** accepted
- **Date:** 2026-12-01
- **Deciders:** Project Pocket team (2 people)

## Context

We build Project Pocket with an AI coding agent (Claude Code). Until now the task loop (plan,
implement, verify, review, record) and the quality rules existed only as text in `AGENTS.md`.
Whether they were followed depended on the agent. Several times formatting or test failures were
noticed late, and the "review" step was a self-review by the agent that wrote the code. Planned
work was spread over `docs/PROGRESS.md` and chat messages, which made the development history
hard to follow from the outside.

## Decision

1. **Hooks** (`.claude/settings.json`): every file the agent edits is formatted at once; before the
   agent may finish, lint, type check and tests run for the changed areas, and red checks send it
   back to work. Tested by `make harness-test`.
2. **Reviewer subagent** (`.claude/agents/reviewer.md`): a second agent with a fresh context reviews
   each change against `AGENTS.md`. It only reports; it cannot edit.
3. **Commands** `/task`, `/review`, `/devlog` make the loop the same for both of us.
4. **Prompts and reflection** in the repository (`docs/prompts/`, `docs/HARNESS.md`).
5. **CI** also enforces coverage limits and runs the integration test with real Keycloak and LDAP.
6. **GitHub Issues** in the course repository are the plan; the repository files are the log.
7. **Agents deliver pull requests; humans approve and merge.** Agents create issues for given
   tasks, branch, commit, push branches and open pull requests (`Closes #n`). They never approve,
   merge, push to `main` or force-push; deny rules in `.claude/settings.json` block those commands.
   Several agents can work in parallel, each on its own branch and worktree. This replaces the
   earlier rule that agents never commit or push.

## Consequences

**Positive**

- Formatting and test failures are caught during the task, not at the end.
- The review is independent of the author.
- Planned, running and finished work is visible in GitHub; the reasons stay in the repository.

**Negative / trade-offs**

- Every edit starts a Docker container (about one second); finishing a task costs about 15–40
  seconds of checks. The check hook skips work when nothing changed since the last green run.
- Hooks and commands only work in Claude Code; other agents get the rules from `AGENTS.md` only.
- The check hook blocks once; on the second attempt it reports and lets the agent stop, so an
  unfixable problem cannot trap it in a loop. The humans still have to read that report.
- Issues live in one repository only; `origin` does not mirror them. The humans mirror `main` to
  `origin` after each merge.
- We have no admin rights on the course repository, so GitHub cannot require reviews; the deny
  rules match command prefixes and are not complete. The humans' approval remains the real gate.
- Agent commits carry the git identity of the human running the session; the partner approves.

## Alternatives considered

- **Rules as text only** — no setup, but nothing enforces them; rejected.
- **Full `make verify` in the stop hook** — complete, but several minutes per answer; rejected in
  favour of area-based checks plus `make verify` in the task loop and CI.
- **A GitHub bot that reviews pull requests** — needs an API key as a repository secret and adds
  little for two people pair-programming on one machine; rejected for now.
- **Agents only propose commits** (the original rule) — safest, but no parallel work and slower
  for us; replaced.
- **Agents may merge after green CI** — fastest, but removes the human gate; rejected.
