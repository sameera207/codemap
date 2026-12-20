# Guide: Where Codemap saves maps and mappings

Codemap stores everything as plain files in your repo, next to your code. Nothing is
kept in a database or in the editor. If it isn't in git, it isn't part of the map.

There are two locations, both at the repo root:

| Location | What it holds | Who reads it |
|---|---|---|
| `docs/arch/` | **Maps**: components, file mappings, ports, lines, generated Mermaid | People (on GitHub, in PRs) and Codemap |
| `.codemap/` | **Tool state**: config, layout, locks, baseline | Codemap, the architecture skill, CI |

Codemap never annotates or modifies your source files to record mappings. Mappings
point *at* your code from the map. The only code Codemap writes is **generated port
interfaces**, into a folder you choose.

---

## Example: a Rails monolith

```
your-rails-app/
├── app/  config/  db/  lib/  ...      ← your code, untouched
│   └── ports/                         ← generated port interfaces (Codemap writes these)
│       └── charge_customer.rb
│
├── docs/arch/                         ← THE MAPS
│   ├── system.md                      ← top-level C4 view: all components + lines
│   ├── payments/
│   │   ├── payments.md                ← component: kind, covers (file mapping), lines + Mermaid
│   │   └── ports/
│   │       └── charge_customer.yaml   ← one port contract per file
│   ├── payments_db/
│   │   └── payments_db.md             ← kind: database, owns_tables
│   └── orders/
│       ├── orders.md
│       └── fulfilment/
│           └── fulfilment.md          ← nested component
│
└── .codemap/                         ← TOOL STATE
    ├── config.yaml                    ← adapters (e.g. ruby@^1), strictness, map root
    ├── layout.json                    ← component positions on the canvas
    ├── ports.lock                     ← approved port versions + hashes
    ├── baseline.json                  ← frozen legacy violations
    └── pending/                       ← editor → Claude Code handoff (gitignored)
        └── plan.json
```

---

## `docs/arch/`: the maps

- **One folder per component.** The folder path is the component ID: `docs/arch/orders/fulfilment/`
  is component `orders/fulfilment`.
- **Each component has a `.md` file** named after its folder. Its YAML frontmatter is the source
  of truth; below it, a Mermaid block is **generated** between
  `<!-- codemap:generated:start -->` and `<!-- codemap:generated:end -->`. Anything else in
  the file (your notes) is preserved.
- **`system.md`** is the top-level view that GitHub renders as the overview diagram.
- **Ports** live in a `ports/` folder inside the component that owns them, one YAML file each.

### Where the file mapping lives

In each component's frontmatter, under `covers`:

```yaml
# docs/arch/payments/payments.md
---
codemap: 1
id: payments
kind: module
covers:
  - "app/services/payments/**"            # glob
  - "app/models/charge.rb"                # single file
  - "!app/services/payments/legacy/**"    # exclusion
ports:
  - ports/charge_customer.yaml
---
```

Rules:
- A file belongs to **at most one** component. Two components covering the same file is an error.
- A file covered by **no** component is **unmapped** (shown in the editor's Unmapped bucket).
- New files that match a component's globs are owned automatically. No map change is needed.

Edit mappings in the editor (Files tab, or drag from Unmapped) or directly in the
frontmatter. Then run `codemap render` (the editor and the architecture skill do this for you).

---

## `.codemap/`: tool state

| File | Purpose | Commit? |
|---|---|---|
| `config.yaml` | Adapters and versions, strict mode, map root, generated-interface folders | Yes |
| `layout.json` | Component x/y on the canvas. Kept separate so moving components doesn't show up as an architecture change | Yes |
| `ports.lock` | Version + hash of each approved port contract. Changed only via `codemap approve` | Yes |
| `baseline.json` | Legacy violations frozen by `codemap baseline`; they're reported but don't fail | Yes |
| `pending/plan.json` | Approved change plan handed from the editor to your Claude Code session | **No** |

Add to `.gitignore`:

```gitignore
.codemap/pending/
```

---

## Generated port interfaces

When you define a port, Codemap generates an idiomatic interface for each language in the
repo and marks it `GENERATED — edit in the map`:

| Language | Default folder | Generates |
|---|---|---|
| Ruby | `app/ports/` | module with method signatures (+ `.rbs` if enabled) |
| TypeScript | `src/ports/` | `interface` |
| Python | `<package>/ports/` | `Protocol` class |
| Elixir | `lib/<app>/ports/` | `@behaviour` with `@callback` specs |

These **are committed**. Checks fail if one is edited by hand. Change the port in the
map instead.

---

## Configuring locations

Both the map root and the interface folders are set in `.codemap/config.yaml`:

```yaml
codemap: 1
map_root: docs/arch            # e.g. "architecture" if you prefer
adapters:
  - ruby@^1.0
generated_interfaces:
  ruby: { dir: app/ports, rbs: true }
  node: { dir: src/ports }
```

The same file says which editor the Codemap editor opens code in (⌘O, or Enter on a component with nothing nested):

```yaml
editor: code                   # code, cursor, zed, or a command with {files}, e.g. "subl -n {files}"
```

Without it, Codemap uses `$VISUAL`, then `$EDITOR`, skipping editors that need a terminal (vim, nano, …), then the OS default app. A component opens as its folder when its covers are one folder, otherwise as its files (up to 20); a file in a finding opens at its line in VS Code, Cursor and Zed.

`.codemap/` itself always lives at the repo root; that's how Codemap finds a repo.

---

## In this repo (dogfooding)

Codemap maps itself with the same layout:

```
docs/arch/
  system.md
  core/core.md          covers: packages/core/**
  contract/contract.md  covers: packages/contract/**
  plugin/plugin.md      covers: packages/plugin/**
  editor/editor.md      covers: apps/editor/**
  adapters/node/node.md   covers: adapters/node/**
.codemap/
  config.yaml           adapters: [node]
```

See [SPEC.md §4–5](../SPEC.md) for the full file formats.
