# @codemap/plugin

Claude Code plugin for Codemap.

- **Architecture skill** (`skills/architecture`): how to work inside the map; never make checks pass by
  editing the map.
- **Context hooks** (`scripts/context-hook.mjs`): give Claude, and any skill it runs (epic
  planners included), the part of the architecture the work is in, not the whole map.
  - `SessionStart` → a one-line index of the components and how to load an area.
  - `UserPromptSubmit` → works out the area from the prompt (component names or IDs, file or folder
    paths) and adds those components' briefs (`codemap brief <component>`): goal, where the code goes,
    nested components, what it may depend on, who uses it, rules. Each component once per session (again
    after `/clear` or a compaction); at most 3 per prompt.
- **Check hooks** (`scripts/check-hook.mjs`):
  - `PostToolUse` on Edit/Write/MultiEdit/NotebookEdit → `codemap check --files <edited file>`.
    Errors go back to Claude (exit 2); warnings are added as context.
  - `Stop` → `codemap render`, then `codemap check --changed`; blocks the stop once with the
    errors, and with any changed file no component covers plus where each component's code lives, so Claude
    moves it into the right component (or proposes a component) before finishing.
  - Silent in repos without `.codemap/` or when no CLI is found.
- **Commands**: `/codemap:check`, `/codemap:open`, `/codemap:init`, and `/codemap:build <component>`,
  which builds a planned component from its goal: Claude proposes files, ports and lines, builds
  after approval, and marks the component built once it adds no check errors. To plan or build with
  another skill instead, give it `codemap brief <component>` (or the editor's **Copy brief**).

The hooks find the CLI at `$CODEMAP_BIN`, then `~/.codemap/bin/codemap` (from
`pnpm install:local`), then `node_modules/.bin/codemap`, then `PATH`.

Install from a local checkout:

```
/plugin marketplace add ~/workspace/codemap
/plugin install codemap@codemap
```
