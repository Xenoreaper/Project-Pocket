---
description: Record the work of this session in docs/DEVLOG.md (and PROGRESS.md if a milestone item changed)
argument-hint: [short title of the entry]
---

Update `docs/DEVLOG.md` for the work of this session. Title, if given: $ARGUMENTS

- Rewrite "Current state" (milestone, what works, next step, open checks, open risks).
- Add one entry at the top of "Log", headed `### <today's date>: <title>`, with: what was done and
  why, how it was verified (commands and results), what was not verified, what is next.
- Facts only. Mark anything unverified as such. Keep it short; link files instead of repeating
  them.
- If a milestone item changed status, update its checkbox in `docs/PROGRESS.md` as well.

Then commit the two files on the task's branch (`docs: …`, Conventional Commits).
