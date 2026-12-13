# Agent harness

How we develop Project Pocket with an AI coding agent (Claude Code), and what keeps its work
correct and explainable. Everything described here is versioned in this repository, so both of us
and every new agent session work the same way.

## Overview

| Part              | Where                                               | What it does                                                      |
| ----------------- | --------------------------------------------------- | ----------------------------------------------------------------- |
| Rules and context | `AGENTS.md` (loaded via `CLAUDE.md`)                | Project goals, hard rules, task loop, commands                    |
| Task command      | `.claude/commands/task.md` → `/task`                | Runs one task through plan → implement → verify → review → record |
| Format hook       | `.claude/hooks/format-file.sh`                      | Formats every file right after the agent edits it                 |
| Guard hook        | `.claude/hooks/guard-git.sh`                        | Blocks merge, approve, push to `main`, force-push before they run |
| Check hook        | `.claude/hooks/check-before-stop.sh`                | Runs lint, type check and tests before the agent may finish       |
| Reviewer          | `.claude/agents/reviewer.md` → `/review`            | A second agent checks the diff against `AGENTS.md`, read-only     |
| Record command    | `.claude/commands/devlog.md` → `/devlog`            | Writes the session into `docs/DEVLOG.md`                          |
| Code graph        | `.claude/skills/graphify`                           | Optional navigation aid (`AGENTS.md` §9)                          |
| CI                | `.github/workflows/ci.yml`                          | The same checks on every push, independent of any agent           |
| Prompts           | `docs/prompts/`                                     | The prompts that started each phase                               |
| Hook tests        | `.claude/hooks/test-hooks.sh` → `make harness-test` | Feeds sample input to both hooks and checks their exit codes      |
| Issues            | GitHub Issues in the course repository              | The plan: open tasks, milestones, progress comments               |
| Records           | `docs/DEVLOG.md`, `docs/PROGRESS.md`, ADRs          | What happened, what is planned, why decisions were made           |

Hooks and commands are Claude Code features. Another agent (e.g. opencode) still gets the rules
from `AGENTS.md`, but the automatic checks only run in Claude Code and in CI.

## The task loop

```mermaid
flowchart LR
    P["1 Plan<br/>(humans approve)"] --> I["2 Implement<br/>+ tests"]
    I -->|"every edit"| F["format hook"]
    F --> I
    I --> V["3 Verify<br/>make verify"]
    V --> R["4 Review<br/>reviewer subagent"]
    R -->|"must fix"| I
    R --> D["5 Record<br/>DEVLOG / PROGRESS"]
    D --> S{"check hook<br/>before finishing"}
    S -->|"red"| I
    S -->|"green"| PR["6 Deliver<br/>branch + pull request"]
    PR --> H["Humans test,<br/>approve, merge"]
```

1. **Plan.** The agent posts steps, files, decisions and open questions. Big tasks and anything in
   `AGENTS.md` §3 rule 2 (dependencies, architecture, schema, CI) wait for our OK.
2. **Implement** with tests. The format hook keeps every edited file formatted.
3. **Verify** with `make verify`, plus `make integration-test` or a throwaway stack when Docker,
   Keycloak, LDAP or server files changed.
4. **Review** by the `reviewer` subagent: it did not write the change and reads it with a fresh
   context.
5. **Record** in the development log.
6. **Deliver** as a pull request: branch pushed, `Closes #<n>`, issue commented.

Before the agent can hand back, the check hook runs the checks once more. Then we test what no
agent can test (browser clicks, Firefox, our server), review the pull request, approve and merge.
Pair-programmed commits name both of us with `Co-authored-by`.

## Automatic checks in detail

**Format hook** (after every `Edit`/`Write`): formats the edited file with Prettier or Ruff inside
the Docker tools container (about one second). A syntax error makes the hook exit with code 2, which
sends the formatter's message straight back to the agent.

**Check hook** (when the agent wants to finish):

- runs only if files changed since the last commit, and skips work if nothing changed since the
  last green run (`.claude/.last-green-check`);
- chooses the checks by area: Prettier always; ESLint, `tsc` and Vitest for `apps/` and
  `packages/`; Ruff and pytest for `backend/`;
- on a failure it exits with code 2: Claude Code keeps the agent working and shows it the output;
- lets the agent stop on the second attempt (`stop_hook_active`), so an unfixable problem cannot
  trap it in a loop. The failure has been reported to it by then.

The full Definition of Done stays `make verify`, which also builds both browsers.

## Pull requests and guardrails

Agents deliver every task as a pull request in the course repository; the humans approve and
merge. Agents may create branches, commit, push branches, open pull requests and work with issues.
They may not approve, merge, push to `main`, force-push or rewrite pushed history
(`AGENTS.md` §3 rule 1, §7a).

| Guardrail                                                                                                                         | Where                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Guard hook: checks every shell command for merge, approve, push to `main`, force-push, branch deletion, rebase, amend, hard reset | `.claude/hooks/guard-git.sh` (PreToolUse), tested by `make harness-test` |
| Deny rules for the same commands (prefix match, second layer)                                                                     | `.claude/settings.json` (`permissions.deny`)                             |
| The author of a pull request cannot approve it                                                                                    | GitHub itself: the partner approves                                      |
| No force-push or deletion of `main`                                                                                               | the course repository's branch rules (checked via the GitHub API)        |
| CI must be green before merging                                                                                                   | `.github/workflows/ci.yml`, checked by the humans                        |

The guard hook reads the whole command; the deny rules only match its start. Both are guardrails,
not a sandbox (a determined script could still call the API in other ways); the rule in `AGENTS.md`
still applies, and the humans' approval is the real gate. The guard reads the command as text, so
it also blocks harmless commands that merely mention such a command (for example in a heredoc);
write such text to a file first. "Never close an issue by hand" is a
rule only, not enforced. We have no admin rights on the course repository, so GitHub
cannot require reviews there.

**Parallel work:** each agent works on its own issue, branch and Git worktree
(`git worktree add ../pocket-<issue> -b <branch> main`). Unit tests and builds are independent; a
running stack, `make integration-test` and `make e2e` use fixed project names and ports; run one
stack at a time per machine.

## GitHub Issues: plan and tracking

Planned work lives as issues in the course repository `hse-classes/llm-ws26-bananenkrieger`, one
milestone per M2–M6. The repository files are the log: `docs/DEVLOG.md` says what happened and why,
`docs/PROGRESS.md` gives the overview and links the issues.

- For a task we give it, the agent creates the issue (title, description, acceptance criteria,
  labels, milestone). New ideas outside the task are drafted first and created after our OK.
- During a task it comments verified steps on the issue.
- The pull request ends with `Closes #<n>`; merging it closes the issue.

Decision and trade-offs: [ADR 0003](decisions/0003-agent-harness-and-issues.md).

## Using it

```bash
claude                        # in the repository; approve the project settings once
/task add tag filter to the popup
/review                       # independent review of the current change
/devlog popup tag filter      # record the session
```

## Reflection: what the agent did well and badly

Concrete cases from this project. They are the reason the harness looks the way it does.

| What happened                                                                                                                                                                                             | Lesson and change                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| The agent replayed the extension's Keycloak login in a script and declared it working. In the real browser Keycloak answered `403 Invalid origin`: the script had not sent the browser's `Origin` header. | A simulation is not the real environment. Manual browser tests stay mandatory for extension work (`AGENTS.md` §3 rule 8).          |
| Unit tests with ldap3's mock server passed. The integration test against a real LDAP server (GLAuth) logged in with the user name `*`, because that server treats an escaped `*` as a wildcard.           | Mocks share our assumptions. `make integration-test` runs real Keycloak and LDAP; login names with filter characters are rejected. |
| A deterministic test found that two edits within one millisecond got the same `updatedAt`, so a page edited during its upload could be marked synced.                                                     | Tests that control timing find races; `updatedAt` now always increases.                                                            |
| The extension was logged out after 30 idle minutes. The agent had tested the token renewal, but not Keycloak's session idle limit.                                                                        | Long-running behaviour needs a long-running check; the extension now uses offline tokens.                                          |
| Passwords failed on one laptop only. The agent measured instead of guessing: Argon2 gave different results for the same input there, the server did not. It changed no code for a hardware fault.         | Diagnose before fixing; record unexplained risks in the DEVLOG.                                                                    |
| Installing the Graphify skill silently added hooks on every file read and made the graph mandatory in `CLAUDE.md`.                                                                                        | Tools that change agent behaviour are reviewed like code; we removed both and kept the skill optional.                             |
| Formatting failures broke `make verify` several times late in a task.                                                                                                                                     | Now caught at once by the format hook.                                                                                             |
| A browser-automation MCP server worked but did not fit our workflow and was removed again.                                                                                                                | Keep only tools the team actually uses.                                                                                            |

Limits that remain: the agent cannot click a browser's native context menu, cannot run Firefox, and
on some machines may not edit `.env.example`; it then hands us the exact lines. It sometimes
replies with more than we need; `AGENTS.md` §8 fixes the reply format.
