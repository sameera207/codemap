---
description: Run Codemap checks and explain any violations
argument-hint: "[--changed] [--strict]"
allowed-tools: ["Bash"]
---

Run Codemap checks for this repo with `codemap check $ARGUMENTS`. Use `~/.codemap/bin/codemap`
if `codemap` is not on PATH.

Summarise the result. For each error, name the file and line, the two components involved, and
the fix you'd suggest under the architecture skill's rules: refactor through a declared line,
or a proposed map change for the user to approve. Don't change any code or map files yet.
