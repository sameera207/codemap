# @portolan/plugin

Claude Code plugin for Portolan.

- **Rutter skill** (`skills/rutter`): how to work inside the chart; never make soundings pass by
  editing the chart.
- **Hooks** (`hooks/hooks.json`, `scripts/soundings-hook.mjs`):
  - `PostToolUse` on Edit/Write/MultiEdit/NotebookEdit → `portolan check --files <edited file>`.
    Errors go back to Claude (exit 2); warnings are added as context.
  - `Stop` → `portolan render`, then `portolan check --changed`; blocks the stop once with the
    errors.
  - Silent in repos without `.portolan/` or when no CLI is found.
- **Commands**: `/portolan:check`, `/portolan:open`, `/portolan:init`.

The hook finds the CLI at `$PORTOLAN_BIN`, then `~/.portolan/bin/portolan` (from
`pnpm install:local`), then `node_modules/.bin/portolan`, then `PATH`.

Install from a local checkout:

```
/plugin marketplace add ~/workspace/portolan
/plugin install portolan@portolan
```
