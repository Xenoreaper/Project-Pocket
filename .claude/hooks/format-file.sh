#!/bin/sh
# Claude Code hook: format a file right after the agent edited it.
#
# Registered in .claude/settings.json as a PostToolUse hook for Edit/Write.
# Claude Code sends a JSON description of the tool call on stdin; we read the
# edited file's path from it and run the project's formatter on that one file:
#   - Prettier for TypeScript, JavaScript, JSON, Markdown, CSS, YAML, HTML
#   - Ruff for Python files in backend/
# Everything runs in the Docker tools container, so no local Node or Python is
# needed (AGENTS.md §9). Tests: .claude/hooks/test-hooks.sh (make harness-test).
#
# Exit codes, as Claude Code reads them:
#   0  done (or nothing to do)
#   1  could not run (Docker down); shown to the humans, the agent continues
#   2  the formatter failed, usually a syntax error; stderr goes back to the
#      agent so it fixes the file at once
set -u

input=$(cat)

# Pull "file_path":"..." out of the JSON without jq (not installed everywhere).
# The pattern stops at the next quote; paths with quotes are not supported.
file=$(printf '%s' "$input" | sed -n 's/.*"file_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
[ -n "$file" ] || exit 0

root="${CLAUDE_PROJECT_DIR:-$(pwd)}"
case "$file" in
  "$root"/*) rel="${file#"$root"/}" ;;
  /*) exit 0 ;; # outside the project, e.g. a scratch file
  *) rel="$file" ;;
esac
[ -f "$root/$rel" ] || exit 0

# Only files a formatter knows are worth starting a container for.
case "$rel" in
  backend/*.py | *.ts | *.tsx | *.js | *.json | *.md | *.css | *.yml | *.yaml | *.html) ;;
  *) exit 0 ;;
esac

cd "$root" || exit 0
if ! docker info >/dev/null 2>&1; then
  # Not the agent's fault: a formatter error here would make it "fix" a correct file.
  echo "Format hook skipped for $rel: Docker is not reachable." >&2
  exit 1
fi

# Run a command in the tools container with the file path as "$1". Passing the
# path as an argument (not inside the command string) keeps any character in a
# file name from being read as shell code. The grep drops Docker's
# "Container … Created" progress lines; the exit code is kept by hand because
# `set -o pipefail` is not POSIX.
tools() {
  out=$(docker compose run --rm -T tools sh -c "$1" _ "$2" 2>&1)
  code=$?
  printf '%s\n' "$out" | grep -v '^ *Container ' || true
  return $code
}

case "$rel" in
  backend/*.py)
    # Ruff runs inside backend/, so the path is made relative to it.
    # shellcheck disable=SC2016 # "$1" is expanded inside the container, on purpose.
    output=$(tools 'cd backend && uv run ruff format "$1"' "${rel#backend/}") || {
      printf 'Ruff could not format %s:\n%s\n' "$rel" "$output" >&2
      exit 2
    }
    ;;
  *)
    # Prettier skips files listed in .prettierignore on its own.
    # shellcheck disable=SC2016 # "$1" is expanded inside the container, on purpose.
    output=$(tools 'pnpm exec prettier --write --log-level warn "$1"' "$rel") || {
      printf 'Prettier could not format %s:\n%s\n' "$rel" "$output" >&2
      exit 2
    }
    ;;
esac
exit 0
