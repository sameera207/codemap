---
description: Run Codemap soundings and explain any violations
argument-hint: "[--changed] [--strict]"
allowed-tools: ["Bash"]
---

Run Codemap soundings for this repo with `codemap check $ARGUMENTS`. Use `~/.codemap/bin/codemap`
if `codemap` is not on PATH.

Summarise the result. For each error, name the file and line, the two boxes involved, and
the fix you'd suggest under the rutter skill's rules: refactor through a declared rhumb line,
or a proposed chart change for the user to approve. Don't change any code or chart files yet.
