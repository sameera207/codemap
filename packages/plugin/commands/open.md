---
description: Open the Codemap editor for this repo, optionally on a container, component or change
argument-hint: "[container, component or change id]"
allowed-tools: ["Bash"]
---

Launch the Codemap editor for this repo by running `codemap open $ARGUMENTS`. It opens on the whole system,
with containers expanded in place to show what you point at: a container opened and selected, a component
selected inside its open container, a change with the containers it touches open and the change selected (its
notes, goals and design). With no ID, run from here it opens on the component that changed last; otherwise
where the engineer left off. `codemap open --level 2` opens on the system with every container closed. Use
`~/.codemap/bin/codemap` if `codemap` is not on PATH. If an editor is already open on this repo, it's
brought forward instead of a second one starting. (`--wait` is for Claude's design review loop: it
keeps running until the engineer clicks Done or closes the editor; if it's stopped first, the engineer
types "continue" and `codemap change summary <id>` reports the round.) (`--describe <component>` opens the Describe dialog on a component: grouping its files into nested components; `/codemap:describe` uses it to hand over its proposal.) The editor shows the map, file ownership and checks,
and updates live as files change.

If the command reports that the editor isn't installed, tell the user to install a release
(`curl -fsSL https://github.com/sameera207/codemap/releases/latest/download/install.sh | sh`), or to run
`pnpm install:local` in their Codemap checkout.
