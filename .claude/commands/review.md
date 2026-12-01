---
description: Let the independent reviewer subagent check this branch's change against AGENTS.md
argument-hint: [what to focus on]
---

Hand the change of this branch (committed and uncommitted) to the `reviewer` subagent. Focus, if given: $ARGUMENTS

Show the reviewer's verdict and findings unchanged. Then, for each "Must fix", say whether you
agree and how you would fix it. Inside `/task`, fix the "Must fix" points yourself (AGENTS.md §7
step 4). When the humans called `/review` on its own, wait for their decision before changing files.
