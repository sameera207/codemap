# @codemap/plugin

Claude Code plugin for Codemap.

- **Architecture skill** (`skills/architecture`): how to work inside the map; never make checks pass by
  editing the map.
- **Context hooks** (`scripts/context-hook.mjs`): give Claude, and any skill it runs (epic
  planners included), the part of the architecture the work is in, not the whole map.
  - `SessionStart` → a one-line index of the components, each planned component's goal, each change
    being designed or built, and each open goal (`<component>#<goal>`), so a request can be matched to
    agreed work that isn't built yet, and how to load an area.
  - `UserPromptSubmit` → works out the area from the prompt (component names or IDs, file or folder
    paths, an open goal's ID, or a change's ID) and adds those components' briefs (a change gets
    `codemap brief --change <id>`) (`codemap brief <component>`): goal, where the code goes,
    nested components, what it may depend on, who uses it, rules. Each component once per session (again
    after `/clear` or a compaction); at most 3 per prompt.
  - `PreToolUse` on Edit/Write/MultiEdit/NotebookEdit → the first edit in a component whose brief this
    session hasn't loaded is denied once, with the brief as the reason; Claude reads it and makes the
    edit again. This holds however the work was asked for, and for planned components with no code yet
    (their `covers` say where the code goes). A write to a file no component covers is denied once with
    where each component's code lives. On Bash, `codemap brief <component>` marks that brief as read.
- **Check hooks** (`scripts/check-hook.mjs`):
  - `PostToolUse` on Edit/Write/MultiEdit/NotebookEdit → `codemap check --files <edited file>`.
    Errors and warnings go back to Claude as context, without blocking, so a change spanning several
    files can finish its half-done steps; `Stop` blocks on whatever is still wrong. Unmapped files aren't
    reported here (the `PreToolUse` hook already stopped that write once).
  - `Stop` → `codemap render`, then `codemap check --changed`; blocks the stop once with the
    errors, and with any changed file no component covers plus where each component's code lives, so Claude
    moves it into the right component (or proposes a component) before finishing.
  - Silent in repos without `.codemap/` or when no CLI is found.
- **Workflow hook** (`scripts/workflow-hook.mjs`): runs the repo's workflow steps (`workflow:` and
  `presets:` in `.codemap/config.yaml`; see `docs/guides/workflows.md`) through `codemap workflow hook`:
  `UserPromptSubmit` (a prompt, or a `/skill` it starts), `PreToolUse` on Bash (a command; a blocking
  check denies it), `PostToolUse` on Skill and file writes, and `Stop`. Silent when the config has no steps.
- **Planning**: when a prompt is planning work (an epic, spec, proposal or plan) in a repo without
  workflow steps (those say where planning happens instead), the prompt hook reminds
  Claude once per session to check the architecture impact before the work is sliced. If it reshapes or
  adds components, Claude gives the engineer facts and questions (as notes on a change, shown in the
  editor), not a design; the engineer designs it in the editor (`codemap open --change <id>`) and Claude
  reviews it, leaving review notes there too.
- **Commands**: `/codemap:check`, `/codemap:open [change]`, `/codemap:init`, `/codemap:describe <component>` (also in the editor: **Describe structure…** on a component)
  (nested components for the structure a component's code already has: files stay where they are, lines
  come from the references, nothing is redesigned), and `/codemap:build <component>`,
  which builds a planned component from its goal (or `/codemap:build <component>#<goal>`, one open goal
  of a component, removed from the map once built; several refs build together as one slice your planner
  chose; Codemap doesn't slice or order a change's goals): Claude proposes files, ports and lines, builds
  after approval, and marks it built with `codemap mark-built` once it adds no check errors. To plan or build with
  another skill instead, give it `codemap brief <component>` (or the editor's **Copy brief**).

The hooks find the CLI at `$CODEMAP_BIN`, then `~/.codemap/bin/codemap` (from
`pnpm install:local`), then `node_modules/.bin/codemap`, then `PATH`.

Install from a local checkout:

```
/plugin marketplace add ~/workspace/codemap
/plugin install codemap@codemap
```
