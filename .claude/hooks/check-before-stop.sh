#!/bin/sh
# Claude Code hook: run the quality checks before the agent may finish a turn.
#
# Registered in .claude/settings.json as a Stop hook. Claude Code runs it when
# the agent wants to hand back to the humans. If the checks fail, the hook exits
# with 2: Claude Code keeps the agent working and shows it the output.
# Tests: .claude/hooks/test-hooks.sh (make harness-test).
#
# To stay fast, it only checks what this branch changed against `main` (the
# committed work of the task plus anything uncommitted):
#   - TypeScript side (apps/, packages/): lint, type check, Vitest
#   - Python side (backend/): Ruff, pytest
#   - any change: Prettier format check (fast, whole repository)
# and it skips everything if nothing changed since the last green run.
# The full Definition of Done stays `make verify` (AGENTS.md §8).
#
# Exit codes, as Claude Code reads them for a Stop hook:
#   0  checks green (or nothing to check): the agent may finish
#   1  could not judge, or still red on the second try: the humans see the
#      message, the agent finishes anyway (see "second attempt" below)
#   2  checks red: the agent must continue and gets the output
set -u

input=$(cat)
root="${CLAUDE_PROJECT_DIR:-$(pwd)}"
cd "$root" || exit 0

# Second attempt: Claude Code sets stop_hook_active when the agent is already
# continuing because of this hook. Blocking again could trap it in a loop when
# a problem cannot be fixed. So the checks still run, but a failure is only
# reported to the humans (exit 1) instead of blocking (exit 2).
fail_code=2
case "$input" in
  *'"stop_hook_active":true'* | *'"stop_hook_active": true'*) fail_code=1 ;;
esac

# The branch base: where this branch left `main`. On `main` itself it is HEAD,
# so only uncommitted work counts there.
base=$(git merge-base HEAD main 2>/dev/null || git rev-parse HEAD)

# What changed: files committed on this branch since the base, plus
# uncommitted and new files. `-z` separates entries with NUL and never quotes
# paths, so names with spaces still match the patterns below.
changed=$( (git diff --name-only -z "$base" HEAD; git status --porcelain -z --untracked-files=all |
  tr '\0' '\n' | cut -c4- | tr '\n' '\0') | tr '\0' '\n' | sed '/^$/d')
[ -n "$changed" ] || exit 0

# A fingerprint of the current changes. Same fingerprint as the last green run
# means nothing new to check, e.g. when the agent only answers a question.
# (xargs without -r: with no new files, `cat` reads the empty pipe and adds
# nothing; this also works with BSD xargs on macOS.)
state_file=.claude/.last-green-check
fingerprint=$( (git diff "$base"; git ls-files --others --exclude-standard -z | xargs -0 cat) 2>/dev/null | cksum)
if [ -f "$state_file" ] && [ "$(cat "$state_file")" = "$fingerprint" ]; then
  exit 0
fi

if ! docker info >/dev/null 2>&1; then
  echo "Quality checks skipped: Docker is not reachable. Run 'make verify' before handing back." >&2
  exit 1
fi

steps="format-check"
if printf '%s\n' "$changed" | grep -qE '^(apps|packages)/'; then
  steps="$steps lint typecheck test"
fi
if printf '%s\n' "$changed" | grep -qE '^backend/'; then
  steps="$steps backend-lint backend-test"
fi

# The escape character, to strip colour codes portably (GNU sed's \x1b is not POSIX).
esc=$(printf '\033')
for step in $steps; do
  if ! output=$(make "$step" 2>&1); then
    {
      echo "Quality check 'make $step' failed. Fix it before handing back (AGENTS.md §3, rule 4)."
      echo "Last lines of the output:"
      printf '%s\n' "$output" | sed "s/${esc}\[[0-9;]*m//g" | tail -n 40
    } >&2
    exit "$fail_code"
  fi
done

printf '%s' "$fingerprint" >"$state_file"
exit 0
