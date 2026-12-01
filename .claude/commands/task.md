---
description: Run one task through the full loop of AGENTS.md and deliver it as a pull request
argument-hint: <issue number, or what to build or fix>
---

Task: $ARGUMENTS

Work through the task loop of `AGENTS.md` §7 and the Git workflow of §7a. Read `AGENTS.md`,
`docs/DEVLOG.md` ("Current state") and the issue (`gh issue view <n> -R
hse-classes/llm-ws26-bananenkrieger`) first. If there is no issue yet, draft one and create it.

1. **Plan.** Post a short plan: steps, files to touch, decisions with your recommendation, open
   questions, new dependencies or permissions. Stop and wait for the humans' OK if the task is big
   or touches anything in §3 rule 2. Otherwise continue.
2. **Branch.** From an up-to-date `main`, create `<type>/<issue>-<short-name>`. When another task
   is running at the same time, use your own worktree (`git worktree add ../pocket-<issue> …`).
3. **Implement** step by step, each step with its tests. The format hook formats every file you
   edit; fix at once what it reports. Commit each logical step (Conventional Commits).
4. **Verify.** Run `make verify`. If Docker, Keycloak, LDAP or the server files changed, also run
   `make integration-test` or start the affected stack in a throwaway Compose project (`-p`).
5. **Review.** Hand the change to the `reviewer` subagent. Fix every "Must fix", decide on each
   "Should fix".
6. **Record.** Update `docs/DEVLOG.md` and, where affected, `PROGRESS.md`, `ARCHITECTURE.md`, the
   README or an ADR. Commit.
7. **Deliver.** Push the branch to `hse` and to `origin` (two separate commands, never chained),
   open the pull request against `main` in the course repository with the body of `AGENTS.md` §8
   and `Closes #<n>`, comment on the issue, and check `gh pr checks`. If a push is refused because
   your permissions do not allow it, stop there and tell the humans the exact push commands.

Never approve or merge, never push to `main`, never force-push (§3 rule 1). Hand back with the
pull request link and the manual browser or server checks the humans still have to do. The Stop
hook runs the quality checks once more before you can finish.
