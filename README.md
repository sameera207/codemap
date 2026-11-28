# Portolan

**Chart your codebase. Mark where the dragons are.**

Portolan is a visual editor for architecture diagrams that live next to your code and drive it. Draw a box, map it to the files it covers, connect boxes with rhumb lines, and mark the interfaces that must not change. Edit the chart and Claude Code updates the code to match. Change the code and soundings tell you whether you've crossed a boundary.

## Vocabulary

| Term | Meaning |
|---|---|
| **Chart** | A Mermaid diagram (C4 component view) saved as markdown in the repo |
| **Box** | A region of code mapped to files or globs |
| **Port** | A defined interface (hexagonal port) with in/out parameters |
| **Rhumb line** | A dependency or call between boxes |
| **Soundings** | The deterministic checker for cross-boundary changes |
| **Drift / Shoal** | Non-breaking / breaking interface change |
| **Uncharted** | Files not covered by any box (terra incognita) |
| **Here be dragons** | Areas flagged as risky or not yet understood |
| **Pilot** | A language adapter (Ruby, Elixir, Python, Node) |
| **Rutter** | The Claude Code skill that keeps chart and code in sync |

## Layout

```
packages/core       chart model, file format, soundings
packages/contract   pilot schema + conformance suite
packages/plugin     Claude Code plugin (rutter skill, hooks, MCP)
apps/editor         Electron editor
adapters/node       reference Node pilot (moves out once the contract is proven)
fixtures/           sample repos for end-to-end tests
docs/arch/          Portolan's own chart
```

Other pilots live in their own repos: `portolan-pilot-ruby`, `portolan-pilot-elixir`, `portolan-pilot-python`.

## Docs

- [SPEC.md](docs/SPEC.md): what to build (file formats, soundings, pilots, editor)
- [DECISIONS.md](docs/DECISIONS.md): why, and what was rejected
- [ROADMAP.md](docs/ROADMAP.md): build order and milestones
- [Guide: repo layout](docs/guides/repo-layout.md): where charts and mappings are saved in your repo

## Getting started (local)

Requires Node 20+ and pnpm 9.

```sh
pnpm install
pnpm install:local      # build, then install a pinned CLI + Node pilot into ~/.portolan
```

`install:local` puts a known-good copy of the CLI in `~/.portolan/bin/portolan` and the Node pilot
in the pilot cache `~/.portolan/pilots/node@<version>/`. The Claude Code hooks run that copy, not
the workspace build, so a broken edit to core can't break the check that guards it. Re-run it
after changing core or the pilot.

### CLI

```sh
portolan check [--changed | --files <f...>] [--strict] [--format json]
portolan render [--check]
portolan which <file>
portolan chart            # full analysis as JSON
portolan brief [box]      # markdown for planners: map of every box, or one box's brief
portolan pilots           # where each configured pilot resolves
portolan init             # set up .portolan/ in a new repo
portolan open             # launch the editor
```

Use `~/.portolan/bin/portolan` or add `~/.portolan/bin` to your PATH. Inside this repo,
`pnpm portolan <command>` runs the workspace build.

### Claude Code plugin

In Claude Code:

```
/plugin marketplace add ~/workspace/portolan
/plugin install portolan@portolan
```

This installs the **rutter** skill, the soundings hooks (after every Edit/Write, and on your
uncommitted changes before Claude stops), and `/portolan:check`, `/portolan:open` and `/portolan:init`.
The hooks do nothing in repos without `.portolan/`.

### Editor

`portolan open` (or `/portolan:open`) launches the read-only editor for the current repo. It
shows the chart, file ownership, ports and soundings, and updates live as files change. To run
it from the checkout instead: `pnpm --filter @portolan/editor start -- --repo <path>`.

## Development

```sh
pnpm build
pnpm test                 # Vitest; fixtures/node-sample has known violations
pnpm portolan check       # Portolan checks itself (see docs/arch/)
```
