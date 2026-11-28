# Portolan — Specification (v1)

> Chart your codebase. Mark where the dragons are.

This is the build spec for Portolan v1. Vocabulary follows the [README](../README.md).
Design rationale lives in [DECISIONS.md](./DECISIONS.md); build order in [ROADMAP.md](./ROADMAP.md).

---

## 1. What Portolan is

A visual editor for **C4 component-level** architecture charts that live in the repo as
markdown and **drive the code**:

- **Chart → code:** edit the chart (add a box, connect boxes, change a port) and the rutter
  skill turns the diff into a plan for Claude Code to implement.
- **Code → chart:** change the code and **soundings** (a deterministic checker) report whether a
  boundary was crossed or a port contract changed.

The user designs **interfaces between modules**; internals are delegated to the agent.
Inside a box, anything goes — new files, refactors, renames — as long as the box's ports and
rhumb lines hold.

### Out of scope for v1
- Sequence diagrams, deployment diagrams, C4 context/container levels beyond a top-level chart.
- Runtime/contract testing (soundings are static only).
- Languages other than Ruby, Elixir, Python, Node/TypeScript.

---

## 2. Core concepts

| Concept | Definition |
|---|---|
| **Box** | A region of code. Owns files via `covers` (globs and/or single files). Has a `kind`. |
| **Port** | An interface on a box with typed inputs/outputs. Direction: `inbound` (driving) or `outbound` (driven). |
| **Rhumb line** | A declared dependency from one box's outbound side to another box's port. |
| **Pilot** | A language adapter: an executable that extracts facts (edges, signatures, routes, tables) from code. |
| **Soundings** | The deterministic checker. Compares facts from pilots against the chart. |
| **Rutter** | The Claude Code skill that keeps chart and code in sync. |
| **Uncharted** | Files covered by no box. |
| **Drift** | A non-breaking port change (e.g. optional field added). |
| **Shoal** | A breaking port change (e.g. required input removed). |
| **Here be dragons** | A box or area explicitly flagged as risky / not yet understood. |

### Ownership rules
1. Every file belongs to **at most one** box. Overlapping `covers` is an error.
2. Files covered by no box are **uncharted** (warning, never an error).
3. New files inside a box's globs are automatically owned. No chart change needed.
4. A box with `dragons: true` is rendered with a warning marker and excluded from strict mode.

---

## 3. Box kinds

`kind` decides what a port *means* and which soundings run. Kinds are plugins
(schema + required pilot commands + rules), so new kinds can be added without core changes.

| Kind | Port means | Soundings | Mermaid shape | Pilot commands needed |
|---|---|---|---|---|
| `component` (default) | Code-level contract (method signatures) | Cross-box references only via declared rhumb lines into port files | `[Box]` | `edges`, `signatures` |
| `http_api` | Endpoints (verb, path, request, response) | Routes extracted from code match declared endpoints; OpenAPI diff for shoals | `{{Box}}` | `routes` |
| `database` | Tables/schemas owned | Only the owning box accesses its tables; migrations only touch owned tables | `[(Box)]` | `tables` |
| `queue` | Message names + payload schemas | Only declared boxes publish/consume each message | `[/Box/]` | `messages` |
| `external` | What we use from a provider (Stripe, Twilio) | Only the adapter box imports the provider SDK | `[(Box)]` dashed | `edges` (package imports) |
| `library` | Shared utilities | May be imported by anyone; may not import any `component` | `[[Box]]` | `edges` |
| `job` | Triggers (queue or schedule) | Only triggered via declared queue/schedule, never called directly | `([Box])` | `edges` |

If a repo's pilot does not support a command a kind needs, soundings **skip that rule with a
warning** rather than fail.

---

## 4. Repository layout (in a user's repo)

```
docs/arch/
  system.md                    # top-level chart: boxes + rhumb lines, generated Mermaid
  payments/
    payments.md                # box definition + generated Mermaid of its neighbourhood
    ports/
      charge_customer.yaml     # one port contract per file
  orders/
    orders.md
    fulfilment/                # nested boxes for large domains
      fulfilment.md
.portolan/
  config.yaml                  # pilots, enabled rules, strictness
  layout.json                  # box x/y positions (kept out of chart diffs)
  ports.lock                   # hash + version per port signature
  baseline.json                # frozen legacy violations (monolith adoption)
  pending/
    plan.json                  # editor → Claude Code handoff (file bridge)
```

- **Box ID = folder path** under `docs/arch/` (e.g. `orders/fulfilment`). Unambiguous references.
- `system.md` is the C4 component overview. Every box `.md` renders its own Mermaid, so the chart
  is browsable on GitHub at every level.
- `layout.json` is separate so moving boxes around doesn't produce noisy architecture diffs.

---

## 5. File formats

### 5.1 Box file (`docs/arch/<id>/<name>.md`)

Frontmatter is the **source of truth**. The Mermaid block is **generated** and never hand-edited.

````markdown
---
portolan: 1
id: payments
label: Payments
description: Charges customers and keeps the ledger   # one line, shown on the canvas
# status: planned                                     # agreed but not built yet (see 5.1.1)
# goal: |                                             # the brief Claude builds a planned box from
#   Charge customers through Stripe; Orders calls it.
kind: component
covers:
  - "app/services/payments/**"
  - "app/models/charge.rb"
  - "!app/services/payments/legacy/**"
ports:
  - ports/charge_customer.yaml
lines:
  - { to: stripe, via: PaymentGateway }
  - { to: payments_db, via: Ledger }
  - { to: billing, note: "Asks Billing to invoice each paid charge" }   # `note`: what the line means
dragons: false
---

# Payments

Free-form human notes about the box go here. Portolan preserves this section.

<!-- portolan:generated:start -->
```mermaid
%% GENERATED by Portolan — edit in the editor or the frontmatter, then run `portolan render`
flowchart LR
  orders[Orders] -->|ChargeCustomer| payments[Payments]
  payments -->|PaymentGateway| stripe[(Stripe)]
  payments -->|Ledger| payments_db[(Payments DB)]
```
<!-- portolan:generated:end -->
````

### 5.1.1 Planned boxes

A box with `status: planned` is agreed in the chart but not built yet. Its `goal` (free text,
multi-line) is the brief: what the box does, what it should offer other boxes and what it should
use. `covers` says where its code will go and may match no files yet, so planned boxes get no
stale-cover warnings. `/portolan:build <id>` has Claude read the goal and the chart, propose
files, ports and rhumb lines for approval, build them, and remove `status: planned` once
soundings are clear. The `goal` stays as a record.

**Planned connections.** While planning, a rhumb line may be drawn by hand when at least one end
is a planned box, with a `note` saying what the connection means (`{ to: billing, note: "Orders
asks Billing to invoice a paid order" }`). It lives in the `lines` of the box that uses the other,
like any line. Briefs show the note, mark the line "(planned)" while either end is planned, and
tell whoever builds the box to build each connection as its note says. Once both ends are built
it is an ordinary line, checked against the code. Lines between two built boxes are never drawn
by hand: they come from the code, and soundings show what it actually references. `note` is
allowed on any line.

### 5.2 Kind-specific fields

```yaml
# database
kind: database
owner: payments
owns_tables: [charges, refunds, ledger_entries]

# http_api
kind: http_api
covers: ["app/controllers/api/**", "config/routes.rb"]
endpoints:
  - { verb: POST, path: /api/v1/charges, port: ChargeCustomer }

# queue
kind: queue
messages:
  - { name: charge.succeeded, publishers: [payments], consumers: [notifications] }

# external
kind: external
packages: { ruby: [stripe], node: ["stripe"] }
adapter: payments
```

### 5.3 Port file (`ports/<name>.yaml`)

Type system is **language-neutral** (JSON-Schema-ish) because ports span four languages.

```yaml
portolan: 1
name: ChargeCustomer
box: payments
direction: inbound            # inbound (driving) | outbound (driven)
version: 1.4.0
implemented_by:
  ruby: "Payments::ChargeService"
operations:
  - name: charge
    input:
      customer_id: string
      amount_cents: int
      idempotency_key: { type: string, optional: true }
    output:
      charge_id: string
      status: { enum: [ok, declined] }
    errors: [InsufficientFunds, CardExpired]
```

Supported types: `string`, `int`, `float`, `bool`, `datetime`, `enum`, `list<T>`, `map<T>`,
named object types (declared under `types:` in the port file), `optional: true` on any field.

### 5.4 `.portolan/config.yaml`

```yaml
portolan: 1
chart_root: docs/arch
pilots:
  - ruby@^1.0                      # resolved from ~/.portolan/pilots/ruby@<version>/
  - node@^1.0
  - { name: python, command: "bin/my-pilot" }   # explicit command, relative to the repo root
strict: false            # true = uncharted files and skipped rules fail
include: ["app/**", "lib/**"]      # files that should be charted (default: everything)
exclude: ["vendor/**"]             # never charted (chart root and .portolan/ always excluded)
baseline: .portolan/baseline.json
generated_interfaces:
  ruby: { dir: app/ports, rbs: true }
  node: { dir: src/ports }
```

### 5.5 `.portolan/ports.lock`

```yaml
ChargeCustomer: { version: 1.4.0, hash: "sha256:…" }
NotifyCustomer: { version: 2.1.0, hash: "sha256:…" }
```

---

## 6. Two-way sync

**Rule:** frontmatter is the truth, Mermaid is always generated, CI guarantees it.

### 6.1 Chart → code
1. User edits in the editor (or edits frontmatter directly).
2. On save: frontmatter written, Mermaid regenerated, layout saved separately.
3. Editor computes a **semantic diff** against the last committed chart:
   box added/removed/renamed, files moved between boxes, rhumb line added/removed,
   port added/changed (classified drift/shoal).
4. Diff is shown as a reviewable **change plan**. On approval it's written to
   `.portolan/pending/plan.json`.
5. The rutter skill picks the plan up in Claude Code and implements it:

| Chart change | Code task |
|---|---|
| Rhumb line removed | Eliminate references from A into B |
| Rhumb line added | Define/route the dependency through B's port |
| Box added with `covers` | Scaffold the box; move listed files; fix references |
| File moved between boxes | Move the file (if path-based), fix references |
| Port added | Generate the interface; implement it in the box |
| Port changed (drift) | Regenerate interface; update implementation |
| Port changed (shoal) | Regenerate interface; update implementation **and all callers** |

### 6.2 Code → chart
1. Code changes (by a human or by Claude Code).
2. Soundings run (hook / pre-commit / CI) and report violations.
3. The rutter skill **may not** silently add a rhumb line or edit a port to make soundings pass.
   It must either refactor to stay inside boundaries, or **propose** the chart change for the
   user to approve in the editor.

---

## 7. Soundings (deterministic checker)

`portolan check [--changed] [--strict] [--format json|text]`

No AI. Same verdict for a human, an agent and CI.

### 7.1 Checks
| # | Check | Result |
|---|---|---|
| 1 | **Boundary**: a reference from box A into box B with no declared A→B rhumb line | error |
| 2 | **Port surface**: a reference into B that hits a file not mapped to one of B's ports | error |
| 3 | **Uncharted**: a file covered by no box | warning (error in strict) |
| 4 | **Overlap**: a file covered by two boxes | error |
| 5 | **Stale cover**: a glob matching zero files | warning |
| 6 | **Generated Mermaid out of date**: regenerated block ≠ committed block | error |
| 7 | **Generated interface edited**: regenerated interface file ≠ committed file | error |
| 8 | **Implementation conformance**: implementation doesn't match port signature | error |
| 9 | **Lock mismatch**: port changed but `ports.lock` not updated via `portolan approve` | error |
| 10 | **Kind rules**: per §3 (routes, table ownership, SDK imports, messages…) | error |

Violations present in `baseline.json` are reported as **legacy** and do not fail.

### 7.2 Implementation conformance by language
| Language | How |
|---|---|
| TypeScript | Generated `interface`; `tsc` enforces |
| Python | Generated `Protocol`; mypy/pyright enforces |
| Elixir | Generated `@behaviour` + `@callback`; compiler warnings treated as errors |
| Ruby | Pilot extracts method names, arity, keyword args (Prism) from `implemented_by` and compares. Full types only if Sorbet/RBS present |

### 7.3 Drift vs shoal classification
| Change | Class |
|---|---|
| Optional input added | drift |
| Output field added | drift |
| Enum value added to an **input** | drift |
| New operation added | drift |
| Required input added | **shoal** |
| Input or output removed | **shoal** |
| Field type changed | **shoal** |
| Optional → required (input) | **shoal** |
| Enum value added to an **output** | **shoal** (callers may not handle it) |
| Operation removed or renamed | **shoal** |
| Error type added | drift (warning) |

Version bump: drift → minor, shoal → major. `portolan approve <Port>` writes the new
version and hash to `ports.lock`. The PR diff on `ports.lock` makes contract changes explicit.

### 7.4 Where soundings run
- Claude Code `PostToolUse` hook on Edit/Write → `portolan check --changed` (fast, touched files only).
- Claude Code `Stop` hook → `portolan render` + `portolan check --changed` (uncommitted changes;
  a chart change forces a full check). Blocks once per stop so Claude fixes or reports it.
- Git pre-commit hook.
- CI (GitHub Action), which also posts the before/after Mermaid PR comment (§10).

---

## 8. Pilots (language adapters)

### 8.1 Contract
A pilot is an **executable** that speaks JSON over stdin/stdout. Pilots are written in their
own language (Ruby pilot in Ruby using Prism, Elixir pilot uses `mix xref`, etc.).

```
portolan-pilot-<lang> describe
  → { "contract": 1, "language": "ruby", "commands": ["edges","signatures","routes","tables"] }

portolan-pilot-<lang> edges --root <dir> [--files <f>...]
  → [{ "from": "app/orders/checkout.rb", "to": "app/models/charge.rb", "kind": "constant", "line": 48 }]

portolan-pilot-<lang> signatures --file <f> --symbol <name>
  → [{ "name": "charge", "params": [{ "name": "customer_id", "kind": "keyreq" }], "arity": 1 }]

portolan-pilot-<lang> routes --root <dir>
  → [{ "verb": "POST", "path": "/api/v1/charges", "handler_file": "app/controllers/api/charges_controller.rb" }]

portolan-pilot-<lang> tables --root <dir>
  → [{ "file": "app/models/charge.rb", "tables": ["charges"], "access": "model" }]

portolan-pilot-<lang> messages --root <dir>
  → [{ "file": "...", "message": "charge.succeeded", "role": "publish" }]
```

- Output validated against `@portolan/contract` JSON schema.
- Core merges output from multiple pilots (polyglot repos).
- Pilots declare `commands` they support; soundings skip rules a pilot can't serve.

### 8.2 Per-language notes
| Pilot | Edges | Notes |
|---|---|---|
| **Ruby** | Constant references resolved to files via Zeitwerk conventions (Prism parser) | No `require`s in Rails. Must handle Rails magic: `has_many`/`belongs_to`/`has_one` → model constants, `constantize`, `send` (best-effort, flagged). Optional precise mode: generate temporary Packwerk `package.yml` from the chart, run `packwerk check`, map back. |
| **Elixir** | `mix xref graph --format` output | Easiest pilot: file-level compile/runtime deps for free. |
| **Python** | `ast` imports | Resolve relative imports against package roots. |
| **Node/TS** | TS compiler API or dependency-cruiser | Reference pilot lives in this monorepo (`adapters/node`). |

### 8.3 Distribution
- Ruby → gem, Elixir → Hex/escript, Python → PyPI, Node → npm, or GitHub release binaries.
- The plugin's pilot manager installs into a global cache `~/.portolan/pilots/<lang>@<version>/`,
  shared across repos; each repo pins versions in `.portolan/config.yaml`.
- Each pilot's CI runs the `@portolan/contract` conformance suite.

---

## 9. Components of Portolan itself

### 9.1 `@portolan/core` (CLI: `portolan`)
TypeScript. Chart model, file format parser/serialiser, Mermaid renderer, soundings, pilot runner,
drift/shoal classifier, interface generators. Imported by both plugin and editor.

Commands:
```
portolan init              # detect pilots, create .portolan/, bootstrap boxes for an existing repo
portolan check             # soundings
portolan render            # regenerate all Mermaid blocks + generated interface files
portolan diff [ref]        # semantic chart diff vs a git ref
portolan approve <Port>    # bump version + update ports.lock
portolan baseline          # freeze current violations
portolan plan              # print/emit the pending change plan
portolan pilots install    # install pilots listed in config
```

### 9.2 `@portolan/plugin` (Claude Code plugin)
- **Rutter skill** — rules for the agent:
  - Never edit generated Mermaid or generated interface files.
  - Never add a rhumb line or change a port to make soundings pass; refactor or propose.
  - On `.portolan/pending/plan.json`: implement the plan, run `portolan check`, report.
  - After any edit to `docs/arch/**`: run `portolan render`.
- **Hooks:** `PostToolUse` (Edit/Write) → `portolan check --changed`; `Stop` → full check + render;
  `SessionStart` → an index of the boxes; `UserPromptSubmit` → the briefs of the boxes the prompt
  is about (named, or owning a path it mentions), each once per session. Claude loads other areas
  with `portolan brief <box>` as the work reaches them, never the whole chart by default. The `Stop` hook also hands back changed files no box covers,
  with where each box's code lives, so they're moved into place before the work ends. Any planning skill (e.g. an epic planner) gets the
  architecture this way, and `portolan brief <box>` can be handed to it directly.
- **Commands:** `/portolan open`, `/portolan check`, `/portolan plan`, `/portolan init`.
- **MCP server (optional):** `which_box(file)`, `get_port(name)`, `list_lines(box)`,
  `check(files)` — lets the agent query the chart instead of reading YAML.

### 9.3 `@portolan/editor` (Electron)
Same launch pattern as draftflow:
- `/portolan open` launches it bound to the repo and the active Claude Code session; shows the
  current pending plan if any.
- Opened standalone (double-click): pick a repo; edits files; the plan is picked up next session.
- Watches `docs/arch/**` and `.portolan/**` so agent changes appear live.

### 9.4 `@portolan/contract`
Pilot JSON schemas, TypeScript types, conformance suite (fixtures + expected output).

---

## 10. GitHub integration
- Every chart `.md` renders on GitHub via its generated Mermaid block.
- Generated Mermaid uses `classDef`/`linkStyle` to mark state: changed boxes, shoal ports
  (orange), drift ports (blue), dragons.
- GitHub Action: on PR, run `portolan check`, post a **before / after** Mermaid comment with
  changed boxes and rhumb lines highlighted and shoals labelled.

---

## 11. Editor UI

Mockups: three directions on the design canvas
(A · Canvas + Inspector, B · Contract change review, C · Interface-first view).

### 11.1 Layout (A)
- **Top bar:** repo/chart path, status chips (shoals pending, violations), Run soundings,
  Send plan to Claude Code.
- **Left sidebar:** box tree (nested), box file counts, **Uncharted** bucket (drag files onto boxes).
- **Canvas:** pan, zoom, fit, minimap, snap-to-grid, auto-layout (React Flow).
- **Right inspector** (selection-dependent), tabs:
  - **Files:** `covers` globs + single files, add/remove, live match count.
  - **Ports:** port list; contract editor (operations, inputs, outputs, errors).
  - **Health:** violations + baseline count for this box.
- **Bottom bar:** latest soundings result, sync status.

### 11.2 Interactions
- **Create box:** toolbar or double-click canvas → choose kind → name → map files.
- **Reuse box:** drag an existing box from the sidebar (from another chart level).
- **Map files:** glob input, file picker, or drag from Uncharted. Live preview of matched files.
- **Ports render as handles on box borders:** inbound on the left, outbound on the right.
- **Planned connections:** dragging from one box's handle to another's opens "Connect boxes" when
  at least one end is planned: direction (with Reverse), the port (preset when dropped on a port
  handle) and a required "what does this connection mean?" note. Lines between built boxes can't be
  drawn; they come from the code. A line's note can be edited from its inspector; planned
  connections can be removed there.
- **Visual states:** solid = declared & present; dashed = declared, not yet in code; purple dotted =
  planned connection (labelled with its port, else its note);
  red dashed = violation (undeclared dependency, with ref count); orange = shoal pending;
  blue = drift pending; line thickness = number of references.
- **Drill down:** double-click a box with nested boxes to open its chart level.

### 11.3 Contract change review (B)
- Counts: shoals, drifts, impacted call sites.
- Side-by-side locked vs proposed contract.
- Each change labelled SHOAL / DRIFT with a one-line reason.
- Blast radius: affected boxes and call sites (file:line).
- Plan preview for Claude Code.
- Actions: Approve shoal & send plan · Keep drifts only (minor bump) · Discard.

### 11.4 Interface-first view (C)
- Toggle: Components / Ports / Files.
- Ports grouped by status (changed, in sync).
- Chart labels each rhumb line with its port and status.
- Problems panel with soundings output, `ports.lock`, filterable.
- Architecture style selector (Hexagonal, Layered) used as a hint for the rutter skill.

---

## 12. Monolith adoption workflow (flagship use case)

For a codebase with no defined boundaries (e.g. a Rails monolith without Packwerk):

1. **`portolan init`** — pilot builds the reference graph; Claude proposes boxes by clustering
   folders + references. Rails folders are layered by type (`models/`, `controllers/`), so boxes
   must cut across folders — `covers` with globs **and** single files handles this.
2. **Observe mode** — boxes drawn and mapped, no enforcement. Canvas shows **actual** edges,
   thickness = reference count.
3. **Baseline** — `portolan baseline` freezes current violations. Existing mess passes; new
   mess fails.
4. **Ratchet** — the agent burns down the baseline one rhumb line at a time
   ("route Orders → Payments internals through `ChargeCustomer`"). The chart turns green.
