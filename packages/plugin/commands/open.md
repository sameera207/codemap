---
description: Open the Codemap editor for this repo, optionally on a change
argument-hint: "[change id]"
allowed-tools: ["Bash"]
---

Launch the Codemap editor for this repo by running `codemap open`, or `codemap open --change $ARGUMENTS`
when a change ID is given (it opens with that change selected: its notes, goals and design). Use
`~/.codemap/bin/codemap` if `codemap` is not on PATH. If an editor is already open on this repo, it's
brought forward instead of a second one starting. (`--wait` is for Claude's design review loop: it
keeps running until the engineer clicks Done or closes the editor; if it's stopped first, the engineer
types "continue" and `codemap change summary <id>` reports the round.) The editor shows the map, file ownership and checks,
and updates live as files change.

If the command reports that the editor isn't installed, tell the user to install a release
(`gh release download --repo sameera207/codemap --pattern install.sh --output - | sh`), or to run
`pnpm install:local` in their Codemap checkout.
