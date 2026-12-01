#!/bin/sh
# Claude Code hook: refuse Git and GitHub commands that only humans may run.
#
# Registered in .claude/settings.json as a PreToolUse hook for Bash, so it runs
# before every shell command the agent wants to execute. AGENTS.md §3 rule 1:
# agents never approve or merge pull requests, never push to `main`, never
# force-push, never rewrite pushed history and never delete branches.
#
# The deny rules in .claude/settings.json only match the start of a command,
# so `git push hse x --force` would slip through them. This hook looks at the
# whole command instead. It is a guardrail, not a sandbox: the humans' review
# and approval remain the real gate. Tests: .claude/hooks/test-hooks.sh.
#
# Exit codes, as Claude Code reads them for a PreToolUse hook:
#   0  allowed
#   2  blocked; stderr tells the agent why
set -u

input=$(cat)

# The shell command from {"tool_input":{"command":"..."}}. JSON escapes are not
# decoded; that is fine for the patterns below, which contain no quotes.
cmd=$(printf '%s' "$input" | sed -n 's/.*"command"[[:space:]]*:[[:space:]]*"\(\([^"\\]\|\\.\)*\)".*/\1/p' | head -n 1)
[ -n "$cmd" ] || exit 0

block() {
  echo "Blocked by .claude/hooks/guard-git.sh: $1 Only the humans may do this (AGENTS.md §3 rule 1)." >&2
  exit 2
}

# Normalise spacing so patterns can rely on single spaces.
c=" $(printf '%s' "$cmd" | tr '\t' ' ' | tr -s ' ') "

# ── GitHub: approving and merging pull requests ──────────────────────────────
case "$c" in
  *" gh pr merge"*) block "Merging a pull request." ;;
  *" gh pr review"*) block "Reviewing or approving a pull request." ;;
  *" gh api "*merge*) block "Merging through the GitHub API." ;;
  *"mergePullRequest"*) block "Merging through the GraphQL API." ;;
esac

# ── Git: rewriting history and deleting branches ─────────────────────────────
case "$c" in
  *" git rebase"*) block "Rebasing (rewrites history)." ;;
  *" git commit "*"--amend"*) block "Amending a commit (rewrites history)." ;;
  *" git reset --hard"*) block "A hard reset (discards work)." ;;
  *" git branch -D "* | *" git branch --delete "*" -f"* | *" git branch -d -f"*) block "Force-deleting a branch." ;;
  *" git pushall"*) block "Pushing to both remotes, including main." ;;
esac

# ── Git: pushes ──────────────────────────────────────────────────────────────
case "$c" in
  *" git push"*) ;;
  *) exit 0 ;;
esac
# Only the part from `git push` onwards counts (a command may chain several).
push=" ${c#* git push}"
case "$push" in
  *" --force"* | *" -f "* | *" -f"[a-z]* | *" +"*) block "A force-push." ;;
  *" --delete"* | *" -d "* | *" :"*) block "Deleting a remote branch." ;;
  *"main"*) block "Pushing to main." ;;
  *" --mirror"* | *" --all"*) block "Pushing all branches." ;;
esac

# A push without a branch name pushes the current branch; on main that is main.
# Count the words after `git push` that are not options: remote, then refspec.
set -f
words=0
for word in $(printf '%s' "$push" | sed 's/[;&|].*//'); do
  case "$word" in -*) ;; *) words=$((words + 1)) ;; esac
done
set +f
if [ "$words" -lt 2 ]; then
  branch=$(git -C "${CLAUDE_PROJECT_DIR:-.}" branch --show-current 2>/dev/null)
  [ "$branch" = "main" ] && block "A push without a branch name while on main."
fi
exit 0
