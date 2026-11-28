# Guide: Where Portolan saves charts and mappings

Portolan stores everything as plain files in your repo, next to your code. Nothing is
kept in a database or in the editor. If it isn't in git, it isn't part of the chart.

There are two locations, both at the repo root:

| Location | What it holds | Who reads it |
|---|---|---|
| `docs/arch/` | **Charts**: boxes, file mappings, ports, rhumb lines, generated Mermaid | People (on GitHub, in PRs) and Portolan |
| `.portolan/` | **Tool state**: config, layout, locks, baseline | Portolan, the rutter skill, CI |

Portolan never annotates or modifies your source files to record mappings. Mappings
point *at* your code from the chart. The only code Portolan writes is **generated port
interfaces**, into a folder you choose.

---

## Example: a Rails monolith

```
your-rails-app/
├── app/  config/  db/  lib/  ...      ← your code, untouched
│   └── ports/                         ← generated port interfaces (Portolan writes these)
│       └── charge_customer.rb
│
├── docs/arch/                         ← THE CHARTS
│   ├── system.md                      ← top-level C4 view: all boxes + rhumb lines
│   ├── payments/
│   │   ├── payments.md                ← box: kind, covers (file mapping), lines + Mermaid
│   │   └── ports/
│   │       └── charge_customer.yaml   ← one port contract per file
│   ├── payments_db/
│   │   └── payments_db.md             ← kind: database, owns_tables
│   └── orders/
│       ├── orders.md
│       └── fulfilment/
│           └── fulfilment.md          ← nested box
│
└── .portolan/                         ← TOOL STATE
    ├── config.yaml                    ← pilots (e.g. ruby@^1), strictness, chart root
    ├── layout.json                    ← box positions on the canvas
    ├── ports.lock                     ← approved port versions + hashes
    ├── baseline.json                  ← frozen legacy violations
    └── pending/                       ← editor → Claude Code handoff (gitignored)
        └── plan.json
```

---

## `docs/arch/`: the charts

- **One folder per box.** The folder path is the box ID: `docs/arch/orders/fulfilment/`
  is box `orders/fulfilment`.
- **Each box has a `.md` file** named after its folder. Its YAML frontmatter is the source
  of truth; below it, a Mermaid block is **generated** between
  `<!-- portolan:generated:start -->` and `<!-- portolan:generated:end -->`. Anything else in
  the file (your notes) is preserved.
- **`system.md`** is the top-level view that GitHub renders as the overview diagram.
- **Ports** live in a `ports/` folder inside the box that owns them, one YAML file each.

### Where the file mapping lives

In each box's frontmatter, under `covers`:

```yaml
# docs/arch/payments/payments.md
---
portolan: 1
id: payments
kind: component
covers:
  - "app/services/payments/**"            # glob
  - "app/models/charge.rb"                # single file
  - "!app/services/payments/legacy/**"    # exclusion
ports:
  - ports/charge_customer.yaml
---
```

Rules:
- A file belongs to **at most one** box. Two boxes covering the same file is an error.
- A file covered by **no** box is **uncharted** (shown in the editor's Uncharted bucket).
- New files that match a box's globs are owned automatically. No chart change is needed.

Edit mappings in the editor (Files tab, or drag from Uncharted) or directly in the
frontmatter. Then run `portolan render` (the editor and the rutter skill do this for you).

---

## `.portolan/`: tool state

| File | Purpose | Commit? |
|---|---|---|
| `config.yaml` | Pilots and versions, strict mode, chart root, generated-interface folders | Yes |
| `layout.json` | Box x/y on the canvas. Kept separate so moving boxes doesn't show up as an architecture change | Yes |
| `ports.lock` | Version + hash of each approved port contract. Changed only via `portolan approve` | Yes |
| `baseline.json` | Legacy violations frozen by `portolan baseline`; they're reported but don't fail | Yes |
| `pending/plan.json` | Approved change plan handed from the editor to your Claude Code session | **No** |

Add to `.gitignore`:

```gitignore
.portolan/pending/
```

---

## Generated port interfaces

When you define a port, Portolan generates an idiomatic interface for each language in the
repo and marks it `GENERATED — edit in the chart`:

| Language | Default folder | Generates |
|---|---|---|
| Ruby | `app/ports/` | module with method signatures (+ `.rbs` if enabled) |
| TypeScript | `src/ports/` | `interface` |
| Python | `<package>/ports/` | `Protocol` class |
| Elixir | `lib/<app>/ports/` | `@behaviour` with `@callback` specs |

These **are committed**. Soundings fail if one is edited by hand. Change the port in the
chart instead.

---

## Configuring locations

Both the chart root and the interface folders are set in `.portolan/config.yaml`:

```yaml
portolan: 1
chart_root: docs/arch            # e.g. "architecture" if you prefer
pilots:
  - ruby@^1.0
generated_interfaces:
  ruby: { dir: app/ports, rbs: true }
  node: { dir: src/ports }
```

`.portolan/` itself always lives at the repo root; that's how Portolan finds a repo.

---

## In this repo (dogfooding)

Portolan charts itself with the same layout:

```
docs/arch/
  system.md
  core/core.md          covers: packages/core/**
  contract/contract.md  covers: packages/contract/**
  plugin/plugin.md      covers: packages/plugin/**
  editor/editor.md      covers: apps/editor/**
  pilots/node/node.md   covers: adapters/node/**
.portolan/
  config.yaml           pilots: [node]
```

See [SPEC.md §4–5](../SPEC.md) for the full file formats.
