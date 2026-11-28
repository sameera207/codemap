# Codemap

**Map your codebase. Mark where the dragons are.**

Codemap is a visual editor for architecture diagrams that live next to your code and drive it. Draw a box, map it to the files it covers, connect boxes with lines, and mark the interfaces that must not change. Edit the map and Claude Code updates the code to match. Change the code and checks tell you whether you've crossed a boundary.

## Vocabulary

| Term | Meaning |
|---|---|
| **Map** | A Mermaid diagram (C4 component view) saved as markdown in the repo |
| **Box** | A region of code mapped to files or globs |
| **Port** | A defined interface (hexagonal port) with in/out parameters |
| **Line** | A dependency or call between boxes |
| **Checks** | The deterministic checker for cross-boundary changes |
| **Breaking change** | An interface change callers must adapt to (a non-breaking one needs only the implementation) |
| **Unmapped** | Files not covered by any box (terra incognita) |
| **Here be dragons** | Areas flagged as risky or not yet understood |
| **Adapter** | A language adapter (Ruby, Elixir, Python, Node) |
| **Architecture** | The Claude Code skill that keeps map and code in sync |

## Layout

```
packages/core       map model, file format, checks
packages/contract   adapter schema + conformance suite
packages/plugin     Claude Code plugin (architecture skill, hooks, MCP)
apps/editor         Electron editor
adapters/node       reference Node adapter (moves out once the contract is proven)
fixtures/           sample repos for end-to-end tests
docs/arch/          Codemap's own map
```

Other adapters live in their own repos: `codemap-adapter-ruby`, `codemap-adapter-elixir`, `codemap-adapter-python`.

## Docs

- [SPEC.md](docs/SPEC.md): what to build (file formats, checks, adapters, editor)
- [DECISIONS.md](docs/DECISIONS.md): why, and what was rejected
- [ROADMAP.md](docs/ROADMAP.md): build order and milestones
- [Guide: repo layout](docs/guides/repo-layout.md): where maps and mappings are saved in your repo
- [Guide: installing, updating and releasing](docs/guides/releasing.md): install on another machine, auto-update, `pnpm release`

## Install a release

On a machine where you don't develop Codemap (macOS, Apple Silicon; Node 20+; `gh auth login`):

```sh
gh release download --repo sameera207/codemap --pattern install.sh --output - | sh
```

It installs the CLI, editor app and Claude Code plugin into `~/.codemap`. They then keep themselves up
to date. See [releasing](docs/guides/releasing.md).

## Getting started (local)

Requires Node 20+ and pnpm 9.

```sh
pnpm install
pnpm install:local      # build, then install a pinned CLI + Node adapter into ~/.codemap
```

`install:local` puts a known-good copy of the CLI in `~/.codemap/bin/codemap` and the Node adapter
in the adapter cache `~/.codemap/adapters/node@<version>/`. The Claude Code hooks run that copy, not
the workspace build, so a broken edit to core can't break the check that guards it. Re-run it
after changing core or the adapter.

### CLI

```sh
codemap check [--changed | --files <f...>] [--strict] [--format json]
codemap render [--check]
codemap which <file>
codemap map              # full analysis as JSON
codemap brief [box]      # markdown for planners: map of every box, or one box's brief
codemap adapters         # where each configured adapter resolves
codemap init             # set up .codemap/ in a new repo
codemap open             # launch the editor
```

Use `~/.codemap/bin/codemap` or add `~/.codemap/bin` to your PATH. Inside this repo,
`pnpm codemap <command>` runs the workspace build.

### Claude Code plugin

In Claude Code:

```
/plugin marketplace add ~/workspace/codemap
/plugin install codemap@codemap
```

This installs the **architecture** skill, the check hooks (after every Edit/Write, and on your
uncommitted changes before Claude stops), and `/codemap:check`, `/codemap:open` and `/codemap:init`.
The hooks do nothing in repos without `.codemap/`.

### Editor

`codemap open` (or `/codemap:open`) launches the read-only editor for the current repo. It
shows the map, file ownership, ports and checks, and updates live as files change. To run
it from the checkout instead: `pnpm --filter @codemap/editor start -- --repo <path>`.

## Development

```sh
pnpm build
pnpm test                 # Vitest; fixtures/node-sample has known violations
pnpm codemap check       # Codemap checks itself (see docs/arch/)
```
