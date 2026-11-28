# Codemap

**Map your codebase. Mark where the dragons are.**

Codemap is a visual editor for architecture diagrams that live next to your code and drive it. Draw a component, map it to the files it covers, connect components with lines, and mark the interfaces that must not change. Edit the map and Claude Code updates the code to match. Change the code and checks tell you whether you've crossed a boundary.

## Vocabulary

| Term | Meaning |
|---|---|
| **Map** | A Mermaid diagram (C4 component view) saved as markdown in the repo |
| **Component** | A region of code mapped to files or globs |
| **Port** | A defined interface (hexagonal port) with in/out parameters |
| **Line** | A dependency or call between components |
| **Checks** | The deterministic checker for cross-boundary changes |
| **Breaking change** | An interface change callers must adapt to (a non-breaking one needs only the implementation) |
| **Unmapped** | Files not covered by any component (terra incognita) |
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

Use this on any machine where you use Codemap but don't develop it, such as a work laptop.

You need:
- macOS on Apple Silicon
- Node 20 or newer
- the GitHub CLI, signed in to an account that can read `sameera207/codemap` (the repo is private)

```sh
brew install gh node        # if you don't have them yet
gh auth login
gh release download --repo sameera207/codemap --pattern install.sh --output - | sh
echo 'export PATH="$HOME/.codemap/bin:$PATH"' >> ~/.zshrc   # put the CLI on your PATH
```

The installer puts everything in `~/.codemap`:

| What | Where |
|---|---|
| CLI | `~/.codemap/bin/codemap` |
| Node adapter | `~/.codemap/adapters/node@<version>/` |
| Editor | `~/.codemap/editor/Codemap.app` (opened by `codemap open`) |
| Claude Code plugin | `~/.codemap/plugin`, registered as `codemap@codemap` |
| Updater | `~/.codemap/update.mjs` |

Start a new Claude Code session to load the plugin. Run the one-liner again whenever you want to
reinstall the latest release.

### Staying up to date

A release install updates itself from GitHub releases:

- **Plugin:** each Claude Code session start runs a background check, at most every 6 hours.
  Sessions never wait for it. The session after an update shows "Codemap updated X → Y".
- **Editor:** it checks on launch and every 6 hours while it's open. When a newer version is
  installed, it offers **Restart now**.
- **By hand:** `codemap update` installs the latest release now. `codemap update --check` only
  reports the installed and latest versions.

Set `CODEMAP_NO_AUTO_UPDATE=1` to turn the background checks off. `CODEMAP_UPDATE_INTERVAL_MINUTES`
changes the interval. A dev install made by `pnpm install:local` (below) is never auto-updated.

## Releasing a new version

Releases are cut from the dev machine. Merge your changes to `main`, then:

```sh
pnpm release:try     # optional: build the package and test install + auto-update in a sandbox
pnpm release         # patch by default; or: pnpm release minor | major | 1.2.3
pnpm release --dry-run   # build and test only; no version bump, tag or push
```

`pnpm release:try` builds the package exactly as CI does and installs it into `out/try/home`. It
doesn't touch `~/.codemap` or Claude Code's plugin config. It then runs the updater against a fake
next version, and prints a command to open the sandboxed editor.

`pnpm release`:
1. checks that `main` is clean and up to date with `origin`
2. builds, runs the tests and `codemap check`
3. asks you to confirm
4. bumps the version in core, contract, editor, plugin, `plugin.json` and `version.ts`
5. commits `Release vX.Y.Z`, tags `vX.Y.Z` and pushes both

The tag push runs the [Release workflow](.github/workflows/release.yml) on an Apple Silicon runner.
It builds, tests and checks again, packages everything, test-installs the package, and publishes a
GitHub release. That release holds `codemap-<version>-darwin-arm64.tar.gz`, `install.sh` and
`latest.json`. Watch it with:

```sh
gh run watch $(gh run list --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId')
```

Installed machines pick up the release within 6 hours, or straight away with `codemap update`. To
rebuild an existing tag, run the workflow by hand from the Actions tab and give it the tag.

The Node adapter keeps its own version. Bump `adapters/node/package.json` by hand when its output
changes.

### First release checklist

1. On the dev machine, run `pnpm install:local`. This installs the current CLI, which has `codemap update`, and marks
   the install as a dev install so it's never auto-updated.
2. Run `pnpm release` from `main`, then watch the workflow. The first run is the real test of the CI
   side.
3. Once the release is published, run the install one-liner above on the other machine.

More detail, including the package layout and how to test pieces on their own, is in
[docs/guides/releasing.md](docs/guides/releasing.md).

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
codemap brief [component]      # markdown for planners: map of every component, or one component's brief
codemap adapters         # where each configured adapter resolves
codemap init             # set up .codemap/ in a new repo
codemap open             # launch the editor
codemap update [--check] # install the latest release (release installs only)
```

Use `~/.codemap/bin/codemap` or add `~/.codemap/bin` to your PATH. Inside this repo,
`pnpm codemap <command>` runs the workspace build.

### Claude Code plugin

A release install registers the plugin for you. On the dev machine, add the checkout as a
marketplace in Claude Code:

```
/plugin marketplace add ~/workspace/codemap
/plugin install codemap@codemap
```

This installs the **architecture** skill, the check hooks (after every Edit/Write, and on your
uncommitted changes before Claude stops), and `/codemap:check`, `/codemap:open` and `/codemap:init`.
The hooks do nothing in repos without `.codemap/`.

### Editor

`codemap open` (or `/codemap:open`) launches the editor for the current repo: the checkout's build after `pnpm install:local`, or
`Codemap.app` on a release install. It
shows the map, file ownership, ports and checks, and updates live as files change. To run
it from the checkout instead: `pnpm --filter @codemap/editor start -- --repo <path>`.

## Development

```sh
pnpm build
pnpm test                 # Vitest; fixtures/node-sample has known violations
pnpm codemap check       # Codemap checks itself (see docs/arch/)
```
