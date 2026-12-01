#!/bin/sh
# Tests for the Claude Code hooks in this folder (run with `make harness-test`).
#
# Each case feeds the JSON that Claude Code would send on stdin into a hook and
# checks its exit code. The probe files live in packages/shared/src/ so the
# real formatter and checks run; they are always removed again, also when a
# case fails (trap).
#
# Needs Docker, like the hooks themselves.
set -u

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root" || exit 1
export CLAUDE_PROJECT_DIR="$root"

probe="packages/shared/src/zz_hook_probe.ts"
state=".claude/.last-green-check"
saved_state=""
[ -f "$state" ] && saved_state=$(cat "$state")

# Restore the repository whatever happens: remove the probe, put back the
# check hook's state file as it was.
cleanup() {
  rm -f "$probe"
  if [ -n "$saved_state" ]; then printf '%s' "$saved_state" >"$state"; else rm -f "$state"; fi
}
trap cleanup EXIT

failures=0

# expect <name> <expected exit code> <hook> <json>
expect() {
  printf '%s' "$4" | ".claude/hooks/$3" >/dev/null 2>&1
  actual=$?
  if [ "$actual" -eq "$2" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1 (expected exit $2, got $actual)"
    failures=$((failures + 1))
  fi
}

edit_json="{\"tool_name\":\"Write\",\"tool_input\":{\"file_path\":\"$root/$probe\"}}"

# ── format-file.sh ───────────────────────────────────────────────────────────
printf 'export const  x={a:1,\nb:2}\n' >"$probe"
expect "format: badly formatted file is fixed" 0 format-file.sh "$edit_json"
if [ "$(cat "$probe")" = "export const x = { a: 1, b: 2 };" ]; then
  echo "ok   format: file content is Prettier style"
else
  echo "FAIL format: file content is not Prettier style"
  failures=$((failures + 1))
fi

printf 'export const = ;\n' >"$probe"
expect "format: syntax error goes back to the agent" 2 format-file.sh "$edit_json"
expect "format: file outside the project is ignored" 0 format-file.sh \
  '{"tool_input":{"file_path":"/tmp/elsewhere.ts"}}'
expect "format: input without a path is ignored" 0 format-file.sh '{"tool_input":{}}'

# ── check-before-stop.sh ─────────────────────────────────────────────────────
# The broken probe is still in place: the checks must fail.
rm -f "$state"
expect "stop: red checks block the agent" 2 check-before-stop.sh '{"stop_hook_active":false}'
expect "stop: second attempt reports without blocking" 1 check-before-stop.sh \
  '{"stop_hook_active":true}'

printf 'export const probe = 1;\n' >"$probe"
expect "stop: green checks let the agent finish" 0 check-before-stop.sh '{"stop_hook_active":false}'
expect "stop: unchanged state is skipped" 0 check-before-stop.sh '{"stop_hook_active":false}'

# ── guard-git.sh ─────────────────────────────────────────────────────────────
cmd_json() { printf '{"tool_input":{"command":"%s"}}' "$1"; }
for allowed in "git push -u hse feat/12-web-login" "git status" "gh pr create --fill" \
  "gh issue view 1" "git merge main" "git commit -m fix"; do
  expect "guard: allows '$allowed'" 0 guard-git.sh "$(cmd_json "$allowed")"
done
for denied in "git push hse feat/x --force" "git push -u hse feat/x -f" "git push hse +feat/x" \
  "git push -u hse main" "git push hse feat/x:main" "git push hse --delete x" "git push hse :x" \
  "git branch -D x" "gh pr merge 1" "gh pr review 1 --approve" \
  "gh api -X PUT repos/a/b/pulls/1/merge" "git rebase main" "git commit --amend --no-edit" \
  "git reset --hard HEAD~1" "make test && git push hse main"; do
  expect "guard: blocks '$denied'" 2 guard-git.sh "$(cmd_json "$denied")"
done

if [ "$failures" -eq 0 ]; then
  echo "All hook tests passed."
else
  echo "$failures hook test(s) failed."
  exit 1
fi
