# @codemap/plugin

Claude Code plugin for Codemap.

- **Rutter skill** (`skills/rutter`): how to work inside the chart; never make soundings pass by
  editing the chart.
- **Context hooks** (`scripts/context-hook.mjs`): give Claude, and any skill it runs (epic
  planners included), the part of the architecture the work is in, not the whole chart.
  - `SessionStart` → a one-line index of the boxes and how to load an area.
  - `UserPromptSubmit` → works out the area from the prompt (box names or IDs, file or folder
    paths) and adds those boxes' briefs (`codemap brief <box>`): goal, where the code goes,
    nested boxes, what it may depend on, who uses it, rules. Each box once per session (again
    after `/clear` or a compaction); at most 3 per prompt.
- **Soundings hooks** (`scripts/soundings-hook.mjs`):
  - `PostToolUse` on Edit/Write/MultiEdit/NotebookEdit → `codemap check --files <edited file>`.
    Errors go back to Claude (exit 2); warnings are added as context.
  - `Stop` → `codemap render`, then `codemap check --changed`; blocks the stop once with the
    errors, and with any changed file no box covers plus where each box's code lives, so Claude
    moves it into the right box (or proposes a box) before finishing.
  - Silent in repos without `.codemap/` or when no CLI is found.
- **Commands**: `/codemap:check`, `/codemap:open`, `/codemap:init`, and `/codemap:build <box>`,
  which builds a planned box from its goal: Claude proposes files, ports and rhumb lines, builds
  after approval, and marks the box built once it adds no soundings errors. To plan or build with
  another skill instead, give it `codemap brief <box>` (or the editor's **Copy brief**).

The hooks find the CLI at `$CODEMAP_BIN`, then `~/.codemap/bin/codemap` (from
`pnpm install:local`), then `node_modules/.bin/codemap`, then `PATH`.

Install from a local checkout:

```
/plugin marketplace add ~/workspace/codemap
/plugin install codemap@codemap
```
