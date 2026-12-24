# Codemap

**A C4 map that Claude Code works within.**

Codemap keeps an architecture map next to your code and holds Claude Code to it. The map says which
parts of the system exist, where each one's code lives, and what each may depend on. Claude reads the
part it's working in before it writes, and checks catch any code that crosses a boundary the map
doesn't allow.

## How it works

```mermaid
flowchart LR
    map["Map<br/>docs/arch/"]
    claude["Claude Code"]
    code["Code"]
    checks{"Checks"}

    map -- "brief: where code goes,<br/>what it may use" --> claude
    claude -- writes --> code
    code --> checks
    checks -- "boundary crossed:<br/>refactor or propose a map change" --> claude
    checks -- clear --> done(["Done"])
```

- **The map** is markdown in your repo (`docs/arch/`): one file per **component**, listing the files it
  covers, the **ports** (interfaces) it offers and the **lines** (dependencies) it's allowed.
- **Claude gets only the part it needs.** A session starts with an index of the components. When a
  prompt or an edit reaches a component, Claude gets that component's brief.
- **Checks run as Claude works**: after every edit, and before it finishes. Claude never changes the map
  to make a check pass. It refactors, or asks you to approve the map change.
- **The editor** (`codemap open`) shows the map as a live canvas: components, the files they cover,
  their connections and any violations. It opens on the whole system (L2: your codebases and the
  **containers** carved inside them); double-click a container to open it in place and see its components
  (L3) beside the rest of the system, and ⌘O on a component opens its code in your own editor. `system.md` and each container's file
  render the same levels as Mermaid on GitHub. Its **Live changes** list shows files as they're written, by
  any Claude session, with the component each one landed in.

## Planning new work

Codemap works with whatever you plan in: a chat with Claude, an epic-planning skill, OpenSpec, or
anything else. It steps in only when the work would change the architecture.

```mermaid
flowchart LR
    start["Chat, epic planner<br/>or spec tool"] --> req["Requirements"]
    req --> gate{"Changes the<br/>architecture?"}
    gate -- no --> briefs["Claude loads the<br/>affected briefs"]
    gate -- yes --> prep["Claude lists facts<br/>and open questions"]
    prep --> design["You design it<br/>in the editor"]
    design --> review["Claude reviews<br/>your design"]
    review -- changes needed --> design
    review -- settled --> planner
    briefs --> planner["Your planner<br/>slices the work"]
    planner --> build["/codemap:build<br/>+ checks"]
```

1. **Claude checks the impact.** For each component the work touches, it decides whether the change stays
   inside the component, reshapes it (a new port or dependency), or needs a new component.
2. **If anything is reshaped or new, you design it.** Claude doesn't propose a design, so you think it
   through without being anchored. It opens the editor on a new **change** with its notes beside the
   canvas: facts from the map (locked ports, risky areas) and questions the spec leaves open.
3. **Claude reviews your design** when you click **Done** in the editor (or close it), against the spec
   and the map. If it finds anything, the editor comes back with its review notes; otherwise Claude
   carries on with your planning flow.
4. **Your planner slices the work.** Codemap records the architecture, not the build order. Your planner
   reads `codemap brief --change <id>`, and each slice is built with `/codemap:build <goal>…` while the
   checks keep the code in bounds.

## Use it from your own workflow

Codemap is its own tool (draw in the editor, `/codemap:build`, checks), and it also fits into a workflow
you already have: an epic planner, Spec Kit, your own skills. You don't change those skills. Instead, you
name the moments in your workflow where Codemap should speak, in `.codemap/config.yaml`:

```yaml
presets: [speckit]                       # ready-made steps for Spec Kit
workflow:
  epic-planning:                         # your names
    when: { skill: core:epic-planner }   # a skill starts, a file is written, a command runs, a stop
    tell: { brief: system, text: "Add an Architecture section to the plan." }
  open-pr:
    when: { command: "gh pr create" }
    check: [changed]                     # changed, plan-architecture, task-components
    on_fail: block
```

- **Tell:** at each step, Claude gets your instruction and the briefs it needs.
- **Check:** Codemap verifies what the step produced: the code stays in bounds, the plan has an
  Architecture section that matches the design (`codemap brief --change <id> --format doc` writes one),
  each task names its component.
- **See it:** `codemap workflow` lists the steps; `codemap workflow try --skill <name>` shows exactly
  what Claude would be told.
- **Close the loop:** `codemap mark-built <component>[#<goal>]` records that a goal is built, from any
  workflow.
- **CI:** `codemap check --changed --base origin/main`.

See [Using Codemap from your own workflow](docs/guides/workflows.md), and the commands a workflow can rely
on in [CONTRACT.md](docs/CONTRACT.md).

## Install

You need macOS on Apple Silicon and Node 20+ (`brew install node`).

```sh
curl -fsSL https://github.com/sameera207/codemap/releases/latest/download/install.sh | sh
echo 'export PATH="$HOME/.codemap/bin:$PATH"' >> ~/.zshrc
```

This installs the CLI, the editor and the Claude Code plugin into `~/.codemap`, and keeps them up to date.
Start a new Claude Code session to load the plugin.

## Use it in a repo

```sh
cd your-repo
codemap init      # or /codemap:init in Claude Code: proposes a first map from your code
codemap adapters install   # the language adapters your repo uses, so checks can read its code
codemap open      # look at the map in the editor
codemap check     # run the checks yourself
```

In Claude Code:

| Command | What it does |
|---|---|
| `/codemap:init` | Set up Codemap and propose an initial map |
| `/codemap:open [change]` | Open the editor, optionally on a change |
| `/codemap:check` | Run the checks and explain any violations |
| `/codemap:build <component>` | Build a planned component, a goal (`component#goal`) or several together |
| `/codemap:describe <component>` | Propose nested components for how a component's code is organised today; review, adjust and write them in chat or in the editor's Describe dialog |

### A system across several repos

Each repo keeps its own map. A **workspace** shows them together: the editor creates one on first run
(or `codemap workspace create <dir>`), and Settings → Repos lists the repos in it, by local checkout, git
URL (any host; only the map files are fetched) or both. Lines between repos are checked against the other
repo's ports, and you're told when the other side changes them. A repo that doesn't exist yet can be
planned in the workspace and linked later. See [the multi-repo spec](docs/specs/multi-repo.md).

Useful CLI commands: `codemap brief [component]` (what Claude reads), `codemap which <file>` (which
component owns a file), `codemap render` (regenerate the diagrams in the map), `codemap --help` for
the rest.

## Languages

Checks read your code through a language **adapter**. `codemap init` picks them from the repo and pins
them in `.codemap/config.yaml`; a repo can use several. `codemap adapters install` downloads them into
`~/.codemap/adapters`, shared by all your repos. Run it again to upgrade, and in CI before `codemap check`:
without its adapter, a language's references aren't checked, which is only a warning.

| Language | Picked when the repo has | What it follows |
|---|---|---|
| Node / TypeScript | `package.json` | imports, `require()`, dynamic `import()`, re-exports |
| Python | `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements.txt` or `Pipfile` | `import` and `from … import`, absolute and relative |
| Ruby / Rails | `Gemfile` | constant references (resolved like Ruby and Zeitwerk do), Rails associations, `require` |

The Python adapter needs Python 3.9+. The Ruby adapter runs on your Ruby and needs prism 1.0+ (`gem install prism` on Ruby 3.3). Adapters live in
[codemap-adapters](https://github.com/sameera207/codemap-adapters), with what each one reports and how to add a
language.

## Learn more

- [SPEC.md](docs/SPEC.md): file formats, checks, adapters and the editor
- [Using Codemap from your own workflow](docs/guides/workflows.md), and [the workflow contract](docs/CONTRACT.md)
- [DECISIONS.md](docs/DECISIONS.md): why it works this way, and what was rejected
- [Repo layout](docs/guides/repo-layout.md): where the map lives in your repo
- [Installing, updating and releasing](docs/guides/releasing.md)
- [ROADMAP.md](docs/ROADMAP.md)

## Develop

Requires Node 20+ and pnpm 9.

```sh
git clone https://github.com/sameera207/codemap.git
cd codemap
pnpm install
pnpm build
pnpm test
pnpm codemap check     # Codemap checks its own map (docs/arch/)
pnpm install:local     # install this checkout into ~/.codemap (the hooks use it)
```

| Folder | What's there |
|---|---|
| `packages/core` | Map model, file format, checks, the `codemap` CLI |
| `packages/contract` | Language adapter schema and conformance suite |
| `packages/plugin` | Claude Code plugin: architecture skill, hooks, commands |
| `apps/editor` | Electron editor |
| `fixtures/` | Sample repos for end-to-end tests |

To try the plugin from a checkout, run `/plugin marketplace add <path to your checkout>`, then
`/plugin install codemap@codemap`. Releases are covered in the
[releasing guide](docs/guides/releasing.md).

## License

[MIT](LICENSE)
