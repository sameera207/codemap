# Codemap — Specification (v1)

> Map your codebase. Mark where the dragons are.

This is the build spec for Codemap v1. Vocabulary follows the [README](../README.md).
Design rationale lives in [DECISIONS.md](./DECISIONS.md); build order in [ROADMAP.md](./ROADMAP.md).

---

## 1. What Codemap is

A visual editor for **C4 container and component levels** architecture maps that live in the repo as
markdown and **drive the code**:

- **Map → code:** edit the map (add a component, connect components, change a port) and the architecture
  skill turns the diff into a plan for Claude Code to implement.
- **Code → map:** change the code and **checks** (a deterministic checker) report whether a
  boundary was crossed or a port contract changed.

The user designs **interfaces between modules**; internals are delegated to the agent.
Inside a component, anything goes — new files, refactors, renames — as long as the component's ports and
lines hold.

### Out of scope for v1
- Sequence diagrams, deployment diagrams, the C4 context level. (Code, the C4 code level, opens in the
  engineer's own editor; see §11.7.)
- Runtime/contract testing (checks are static only).
- Languages other than Ruby, Elixir, Python, Node/TypeScript.

---

## 2. Core concepts

| Concept | Definition |
|---|---|
| **Component** | A region of code. Owns files via `covers` (globs and/or single files). Has a `kind`. |
| **Port** | An interface on a component with typed inputs/outputs. Direction: `inbound` (driving) or `outbound` (driven). |
| **Line** | A declared dependency from one component's outbound side to another component's port. |
| **Adapter** | A language adapter: an executable that extracts facts (edges, signatures, routes, tables) from code. |
| **Checks** | The deterministic checker. Compares facts from adapters against the map. |
| **Architecture** | The Claude Code skill that keeps map and code in sync. |
| **Unmapped** | Files covered by no component. |
| **Non-breaking change** | A non-breaking port change (e.g. optional field added). |
| **Breaking change** | A breaking port change (e.g. required input removed). |
| **Here be dragons** | A component or area explicitly flagged as risky / not yet understood. |

### Ownership rules
1. Every file belongs to **at most one** component. Overlapping `covers` is an error.
2. Files covered by no component are **unmapped** (warning, never an error).
3. New files inside a component's globs are automatically owned. No map change needed.
4. A component with `dragons: true` is rendered with a warning marker and excluded from strict mode.

---

## 3. Component kinds

`kind` decides what a port *means* and which check run. Kinds are plugins
(schema + required adapter commands + rules), so new kinds can be added without core changes.

| Kind | Port means | Checks | Mermaid shape | Adapter commands needed |
|---|---|---|---|---|
| `module` (default) | Code-level contract (method signatures) | Cross-component references only via declared lines into port files | `[Component]` | `edges`, `signatures` |
| `http_api` | Endpoints (verb, path, request, response) | Routes extracted from code match declared endpoints; OpenAPI diff for breaking changes | `{{Component}}` | `routes` |
| `database` | Tables/schemas owned | Only the owning component accesses its tables; migrations only touch owned tables | `[(Component)]` | `tables` |
| `queue` | Message names + payload schemas | Only declared components publish/consume each message | `[/Component/]` | `messages` |
| `external` | What we use from a provider (Stripe, Twilio) | Only the adapter component imports the provider SDK | `[(Component)]` dashed | `edges` (package imports) |
| `library` | Shared utilities | May be imported by anyone; may not import any `module` | `[[Component]]` | `edges` |
| `job` | Triggers (queue or schedule) | Only triggered via declared queue/schedule, never called directly | `([Component])` | `edges` |

If a repo's adapter does not support a command a kind needs, checks **skip that rule with a
warning** rather than fail.

The map calls all of these ports (`ports:`, a line's `via:`), but the editor names them in the kind's words:
a module's port, an HTTP API's endpoint, a database's table, a queue's message, an external's operation, a
library's export, a job's trigger ("Through endpoint", "Endpoints (2)"). Where kinds mix, it says entry point.

---

## 4. Repository layout (in a user's repo)

```
docs/arch/
  system.md                    # top-level map: components + lines, generated Mermaid
  payments/
    payments.md                # component definition + generated Mermaid of its neighbourhood
    ports/
      charge_customer.yaml     # one port contract per file
  orders/
    orders.md
    fulfilment/                # nested components for large domains
      fulfilment.md
.codemap/
  config.yaml                  # adapters, enabled rules, strictness
  local.yaml                   # where other codebases are checked out here (gitignored)
  layout.json                  # component x/y positions (kept out of map diffs)
  ports.lock                   # hash + version per port signature
  baseline.json                # frozen legacy violations (monolith adoption)
  pending/
    plan.json                  # editor → Claude Code handoff (file bridge)
```

- **Component ID = folder path** under `docs/arch/` (e.g. `orders/fulfilment`). Unambiguous references.
- **Nesting stops one level below a component** (D26): a component may have nested components, and those may
  not have their own; containers aren't a level. A nested component links to anything outside its parent
  through the parent: the line is drawn between the parents, and covers what's nested in them.
- `system.md` renders the C4 container view (L2), then the component view (L3) inside each codebase
  that isn't carved into containers. A container's `.md`, and any component with nested components,
  renders its own L3 view; every other component renders itself with its neighbours. The map is browsable
  on GitHub at every level, with the same drill-down as the editor.
- `layout.json` is separate so moving components around doesn't produce noisy architecture diffs.

---

## 5. File formats

### 5.1 Component file (`docs/arch/<id>/<name>.md`)

Frontmatter is the **source of truth**. The Mermaid block is **generated** and never hand-edited.

````markdown
---
codemap: 1
id: payments
label: Payments
description: Charges customers and keeps the ledger   # one line, shown on the canvas
# codebase: billing                                   # code lives in another repo (see 5.1.2)
# status: planned                                     # agreed but not built yet (see 5.1.1)
# goal: |                                             # the brief Claude builds a planned component from
#   Charge customers through Stripe; Orders calls it.
# change: refunds                                     # a planned component's change (see 5.1.4)
# container: true                                     # a virtual container: a top-level area of the system (see 5.1.5)
# goals:                                              # open goals: agreed changes, not built yet (see 5.1.3)
#   - id: refunds
#     change: refunds
#     text: Refund a cancelled order's charge
kind: module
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

Free-form human notes about the component go here. Codemap preserves this section.

<!-- codemap:generated:start -->
```mermaid
%% GENERATED by Codemap — edit in the editor or the frontmatter, then run `codemap render`
flowchart LR
  orders[Orders] -->|ChargeCustomer| payments[Payments]
  payments -->|PaymentGateway| stripe[(Stripe)]
  payments -->|Ledger| payments_db[(Payments DB)]
```
<!-- codemap:generated:end -->
````

### 5.1.1 Planned components

A component with `status: planned` is agreed in the map but not built yet. Its `goal` (free text,
multi-line) is the brief: what the component does, what it should offer other components and what it should
use. `covers` says where its code will go and may match no files yet, so planned components get no
stale-cover warnings. `/codemap:build <id>` has Claude read the goal and the map, propose
files, ports and lines for approval, build them, and remove `status: planned` once
checks are clear. The `goal` stays as a record.

**Planned connections.** While planning, a line may be drawn by hand when at least one end
is a planned component, with a `note` saying what the connection means (`{ to: billing, note: "Orders
asks Billing to invoice a paid order" }`). It lives in the `lines` of the component that uses the other,
like any line. Briefs show the note, mark the line "(planned)" while either end is planned, and
tell whoever builds the component to build each connection as its note says. Once both ends are built
it is an ordinary line, checked against the code. Lines between two built components are never drawn
by hand: they come from the code, and checks show what it actually references, unless the line is
planned for a goal (§5.1.3). `note` is allowed on any line.

### 5.1.2 Codebases

A map can describe code that lives in more than one repo: for example a monolith and the
services around it. Each repo is a **codebase**, declared once in `system.md`:

```yaml
---
codemap: 1
label: Shop
codebases:
  - id: billing                      # components refer to it by this ID
    name: Billing service            # shown in the editor and briefs
    repo: git@github.com:acme/billing.git
---
```

Where each codebase is checked out differs per machine, so local paths go in
`.codemap/local.yaml`, which `codemap init` adds to `.gitignore`:

```yaml
codebases:
  billing: ../billing                # relative to this repo, or absolute
```

- A top-level component names its codebase with `codebase: billing`. A component without one lives in the
  repo the map is in.
- **Nested components inherit** their parent's codebase and don't write it. A nested component that names a
  different codebase is an error. Moving a component inside another drops its own `codebase`. Moving it
  out to the top level writes down the one it had.
- A codebase is **this repo** when its local path resolves to the repo root, or its `repo` URL
  matches one of this repo's git remotes. SSH, HTTPS and `scp` forms are treated as equal. Its
  components are checked like any other, so a team can list every codebase, this one included.
- **Each repo owns its own map.** A line to a component in another repo names it `<codebase>:<id>`
  (`{ to: billing:payments, via: ChargeCustomer, note: "…" }`). It can't be seen in this repo's code (an HTTP
  call, a queue), so it's drawn by hand with a `note`, and it's checked against the other repo's port, read
  from its checkout or, if there is none, its default branch. `.codemap/ports.lock` records under `uses:`
  the port's version and hash this repo was built against; a change to it since is reported by the
  `cross-repo` check (a warning, or an error for a breaking change or a removed port when `strict: true`)
  until `codemap approve billing:ChargeCustomer` records it again.
- **Workspaces** show several repos' maps together as one system: a folder outside any repo, created by the
  editor or `codemap workspace create`, listing the repos (URL, local checkout, whose). It holds no
  components, except a repo that doesn't exist yet (a *planned* repo).
- **Labels (older maps).** Components here that name another codebase (`codebase: billing`) are labels: their
  `covers` are paths in that repo, checks here skip them, and their briefs say where it's checked out.
  `codemap move-to-repo billing` moves them into that repo's own map once it has one.
- Errors: an unknown codebase ID, a codebase declared twice, a nested component naming a different
  codebase from its parent, or a line to `<codebase>:<id>` naming an undeclared codebase or this repo.
  A codebase still used by a component can't be removed.

The full design, with workspaces, fetching, links between repos, changes across repos and migration, is
in [specs/multi-repo.md](specs/multi-repo.md).

### 5.1.3 Goals

A **goal** is an agreed change to a component that isn't built yet. It's for changes to the
architecture (a new port, a new connection, a nested component, a change in where code goes), not for
every task. Goals are listed under `goals:`, each with an `id` (lowercase words joined by hyphens, unique
within the component), a `text` saying what to build, and optionally the `change` it's part of
(§5.1.4). A goal is referred to as `<component>#<id>`.

- `codemap brief <component>#<goal>` puts that goal on top of the component's brief;
  `/codemap:build <component>#<goal>` builds it.
- A goal is **removed** from the map once it's built; git keeps the record. The map only ever lists
  open work.
- **Goal lines.** A line between two built components can be drawn by hand when it's planned for an open
  goal of the component it starts from: `{ to: payments, via: RefundCustomer, goal: refunds, note: "…" }`.
  It's planned (dashed, and not expected in the code) while that goal is open. When the goal is built,
  `goal:` is removed from the line and it becomes an ordinary line, checked against the code; when a goal
  is dropped, its lines go with it. A line naming a goal its component doesn't have is an error.
- **Goals on a line that works.** A line is identified by its ends, its port and its goal, so a goal line can
  sit beside a line that already works between the same components, and several goals can each plan one.
  The editor draws them as one line with a chip (`+1 goal`); its inspector shows how the line works today and
  what each goal adds. When such a goal is built its line merges into the one that works, and the engineer
  chooses whether its note is folded into that line's note: in the editor when marking it built, and from
  the CLI with `codemap mark-built <component>#<goal> --fold-notes` or `--keep-notes` (it stops and asks
  when neither is given and the goal line has a note).
- **Goals that remove a line.** A line that works today is removed by a goal, since the code makes it: the
  line is marked `remove: <goal>` with an open goal of the component it starts from
  (`{ to: payments, via: ChargeCustomer, remove: queue-charges }`). It stays, and stays checked, while the
  goal is open; the goal's text says what changes and what takes the line's place. When the goal is built
  the line is deleted: `codemap mark-built` (and the editor) refuse while the code still references the other
  end, listing each reference (`--force` deletes the line anyway, and checks then flag what's left). When the
  goal is dropped, the line stays as it is. A `remove` naming a goal its component doesn't have is an error;
  `remove` on a goal line is an error too (delete a planned line instead). In the editor, **Remove
  connection…** on a line that works opens a dialog showing how it works today (its note, and every
  reference in the code behind it) and asks for the goal: a new one, whose text starts from the line's
  note and has to be rewritten as the change, or an open one. The canvas draws the line faded and broken up
  with a red `− goal` chip; its inspector names the goal and offers **Keep this connection**, which takes
  the mark off. Mermaid draws it with a cross (`--x`).
- **Now / Planned.** A switch on the canvas picks what it draws. Planned (the default) is the map as above.
  Now is how the system works today: no planned components, no lines planned for open goals or to planned
  components, no goal chips. A goal's line whose code already makes the call stays, drawn as a line that
  works, and a line a goal removes is drawn as it works today. The inspector still shows goals in either. The choice is kept between sessions; dragging a new
  connection switches to Planned.

### 5.1.4 Changes

A **change** is a design that spans components, agreed before it's built. It lives in `docs/arch/changes/<id>.md` (`changes` is reserved and isn't a
component) while it's designed and built, and is deleted once its last goal is built.

A change records **architecture only**: what the system will look like once it's built. How the work is
sliced into tickets or PRs, and in what order, is the planner's job (an epic planner, a spec tool such as
OpenSpec, or the user), not Codemap's. Codemap gives the planner the facts it needs (what each goal needs
from the others) and builds whatever goals a slice names (see D19).

````markdown
---
codemap: 1
id: refunds
title: Refunds for cancelled orders
---

# Refunds for cancelled orders

## Problem
## Decisions
## Out of scope
## Open questions

<!-- codemap:generated:start -->
(the change's Mermaid view, then a "Goals" table)
<!-- codemap:generated:end -->
````

- **The design** is the body: free-form markdown. The sections above are suggestions; anything another
  workflow produces (a requirements interview, constraints, acceptance criteria) belongs here too and is
  passed through unchanged.
- **The change's goals** are the open goals and planned components tagged `change: <id>`, listed in map
  order (new components first). Their lines (goal lines, and lines to or from the change's new components)
  are the change's lines. Each goal **needs** the change's other goals whose components it uses through
  those lines. That's a fact for the planner, not a build order: Codemap doesn't order or group them.
- **The generated block** shows the change's view (its goals' components and the components its lines
  reach; new components and its lines dashed, existing components it changes highlighted) and a goals
  table (goal, what, where its code goes, connections, needs), so a design PR can be reviewed from this one
  file.
- `codemap brief --change <id>` gives the whole design, self-contained for a planner or an agent with no
  other context: the body, the diagram, and per goal what it needs and what needs it, where its code goes,
  what it may depend on (with port operations), who uses it and when it's done. `--format json` gives the
  same as data (`goals[]`, each with `needs` and `neededBy`) for tools.
- **Source and notes.** `source:` links the spec, epic or proposal the change came from. `notes:` hold
  what Claude found while planning and its review of the design, so the engineer sees them in the editor:

  ```yaml
  source: https://wiki.example.com/epics/refunds
  notes:
    - id: chargecustomer-is-locked
      kind: context            # a fact or constraint from the map
      about: payments          # component(s) it's about; lit up in the editor
      text: ChargeCustomer is locked and used by Orders and Billing.
    - id: partial-refunds
      kind: question           # something the spec leaves open
      text: Are partial refunds in scope?
      answer: No, full refunds only   # the engineer's answer (answering resolves it)
      resolved: true
    - id: orders-skips-port
      kind: review             # Claude's review of the engineer's design
      about: [orders, payments]
      text: Orders calls Payments directly instead of through RefundCustomer.
  ```

  Notes state facts, questions and findings; they never propose a design. They're listed in the change's
  brief and generated block. `codemap change note <id> add|answer|resolve|reopen|remove|clear` manages
  them; a note about a component that doesn't exist is a warning.
- **Who designs.** While planning, Claude sorts the components the work touches into *inside* (no map
  change), *reshaped* (a goal) and *new* (a planned component). If anything is reshaped or new, it gives
  the engineer facts and questions, not a design, and offers to open the editor on a new change
  (`codemap open --change <id> --wait`, run in the background). The engineer designs and clicks **Done**
  (or closes the editor); the wait ends and prints what changed in the design. Claude reviews against
  the spec and the map; with findings, it leaves `review` notes and opens the editor again, and once the
  design is settled it returns to the planning workflow it came from. Claude drafts a design only when
  asked (see D20).
- **The wait** is a handshake through `.codemap/pending/` (gitignored): `waiting.json` (`{ change }`)
  while `open --wait` runs, so the editor shows Done for that change; `done.json` (`{ change }`) from the
  Done button ends it, as does the editor's process exiting. `waiting.json` also holds the waiting
  process's pid and the design as it was when the wait started. If that process is stopped (Claude Code
  can time out a long wait), the file stays: the editor sees the pid is gone and tells the engineer to
  click Done and type "continue" in Claude Code, and `codemap change summary <id>` then reports the
  round from the saved snapshot and clears the handshake.
- `/codemap:build <ref> [<ref>…]` builds the goals a slice names, together, with one plan. Given a change
  ID, it lists the change's goals and asks which to build; it never picks an order itself.
- `codemap change new <id> --title … [--body-file …] [--source …]`, `codemap change set <id> [--title …] [--source …]`,
  `codemap change note <id> …`,
  `codemap change done <id>` (refused while goals are left) and `codemap change list` manage changes.
- **Checks:** a goal naming a change that doesn't exist is an error, as is a built component still tagged
  with a change; a change with no goals left is a warning (finish it).

### 5.1.5 Containers

The map has two C4 levels: **containers** (L2) and **components** (L3). A container is either a whole
**codebase** (§5.1.2), or a **virtual container**: a boundary carved inside a codebase, usually a monolith,
and checked like any component boundary.

```yaml
id: billing
label: Billing
kind: module
container: true
covers: []          # usually none: its code is in the components nested in it
```

- Only a top-level `module` can be a container. A container can't sit inside another component; moving one
  inside clears `container: true` and says so.
- A codebase with no virtual containers is one container. Once it has one, its top-level modules outside
  every container go in an automatic **Ungrouped** box, so carving can be gradual.
- Top-level databases, queues and externals are drawn at L2 beside the containers.
- References between two virtual containers are boundary findings like any other; the message names the
  containers first ("Admin reaches into Billing: …"), then the component detail. The plugin's Stop and
  PostToolUse hooks list the container pairs crossed first, then each finding.
- Briefs know containers: the session-start index and `codemap brief` list components under their
  containers once a codebase is carved, and `codemap brief <container>` briefs one container.
- Carving is by hand for now: `+ New…` → **A container** in the editor (**Make it a component** in its inspector undoes it), or `container: true`, then move components
  in (drag in the sidebar, or `moveComponent`).

Container IDs: a virtual container is its component ID; a codebase that is one container is
`codebase:<id>` (`codebase:.` for the repo the map lives in when `system.md` doesn't list it); Ungrouped
is `ungrouped:<codebase>`. Core's analysis carries `containers`, `containerLines` (L3 lines rolled up to
one per container pair, with summed references and the worst status) and `containerOf`.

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
codemap: 1
name: ChargeCustomer
component: payments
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

### 5.4 `.codemap/config.yaml`

```yaml
codemap: 1
map_root: docs/arch
adapters:
  - ruby@^1.0                      # resolved from ~/.codemap/adapters/ruby@<version>/
  - node@^1.0
  - { name: python, command: "bin/my-adapter" }   # explicit command, relative to the repo root
strict: false            # true = unmapped files and skipped rules fail
include: ["app/**", "lib/**"]      # files that should be mapped (default: everything)
exclude: ["vendor/**"]             # never mapped (map root and .codemap/ always excluded)
baseline: .codemap/baseline.json
generated_interfaces:
  ruby: { dir: app/ports, rbs: true }
  node: { dir: src/ports }
presets: [speckit]                 # ready-made workflow steps (D22)
editor: code                       # where code opens (§11.7): code, cursor, zed, or a command with {files}
checks:
  container-ungrouped: true        # optional checks, off by default
workflow:                          # named steps: when Codemap tells Claude what, and what it checks
  open-pr:
    when: { command: "gh pr create" }   # skill | file | command | prompt | stop
    tell: { brief: named, text: "…" }   # brief: system | named | change
    check: [changed]                    # changed | plan-architecture | task-components
    on_fail: block                      # block | warn
```

Workflow steps are described in `docs/guides/workflows.md`, and the commands any workflow can rely on in
`docs/CONTRACT.md`.

### 5.5 `.codemap/ports.lock`

```yaml
ChargeCustomer: { version: 1.4.0, hash: "sha256:…" }
NotifyCustomer: { version: 2.1.0, hash: "sha256:…" }
```

---

## 6. Two-way sync

**Rule:** frontmatter is the truth, Mermaid is always generated, CI guarantees it.

### 6.1 Map → code
1. User edits in the editor (or edits frontmatter directly).
2. On save: frontmatter written, Mermaid regenerated, layout saved separately.
3. Editor computes a **semantic diff** against the last committed map:
   component added/removed/renamed, files moved between components, line added/removed,
   port added/changed (classified breaking or non-breaking).
4. Diff is shown as a reviewable **change plan**. On approval it's written to
   `.codemap/pending/plan.json`.
5. The architecture skill picks the plan up in Claude Code and implements it:

| Map change | Code task |
|---|---|
| Line removed | Eliminate references from A into B |
| Line added | Define/route the dependency through B's port |
| Component added with `covers` | Scaffold the component; move listed files; fix references |
| File moved between components | Move the file (if path-based), fix references |
| Port added | Generate the interface; implement it in the component |
| Port changed (non-breaking) | Regenerate interface; update implementation |
| Port changed (breaking) | Regenerate interface; update implementation **and all callers** |

### 6.2 Code → map
1. Code changes (by a human or by Claude Code).
2. Checks run (hook / pre-commit / CI) and report violations.
3. The architecture skill **may not** silently add a line or edit a port to make checks pass.
   It must either refactor to stay inside boundaries, or **propose** the map change for the
   user to approve in the editor.

---

## 7. Checks (deterministic checker)

`codemap check [--changed] [--strict] [--format json|text]`

No AI. Same verdict for a human, an agent and CI.

### 7.1 Checks
| # | Check | Result |
|---|---|---|
| 1 | **Boundary**: a reference from component A into component B with no declared A→B line | error |
| 2 | **Port surface**: a reference into B that hits a file not mapped to one of B's ports | error |
| 3 | **Unmapped**: a file covered by no component | warning (error in strict) |
| 4 | **Overlap**: a file covered by two components | error |
| 5 | **Stale cover**: a glob matching zero files | warning |
| 6 | **Generated Mermaid out of date**: regenerated block ≠ committed block | error |
| 7 | **Generated interface edited**: regenerated interface file ≠ committed file | error |
| 8 | **Implementation conformance**: implementation doesn't match port signature | error |
| 9 | **Lock mismatch**: port changed but `ports.lock` not updated via `codemap approve` | error |
| 10 | **Kind rules**: per §3 (routes, table ownership, SDK imports, messages…) | error |
| 11 | **Container ungrouped** (optional, `checks: { container-ungrouped: true }`): a top-level module outside every container once its codebase has one | warning |
| 12 | **Nesting**: a component nested two levels below a component (D26) | error |
| 13 | **Nesting**: a line from a nested component to anything outside its parent; names the line between the parents to draw instead | warning |

Violations present in `baseline.json` are reported as **legacy** and do not fail.

### 7.2 Implementation conformance by language
| Language | How |
|---|---|
| TypeScript | Generated `interface`; `tsc` enforces |
| Python | Generated `Protocol`; mypy/pyright enforces |
| Elixir | Generated `@behaviour` + `@callback`; compiler warnings treated as errors |
| Ruby | Adapter extracts method names, arity, keyword args (Prism) from `implemented_by` and compares. Full types only if Sorbet/RBS present |

### 7.3 Breaking vs non-breaking changes
| Change | Class |
|---|---|
| Optional input added | non-breaking |
| Output field added | non-breaking |
| Enum value added to an **input** | non-breaking |
| New operation added | non-breaking |
| Required input added | **breaking** |
| Input or output removed | **breaking** |
| Field type changed | **breaking** |
| Optional → required (input) | **breaking** |
| Enum value added to an **output** | **breaking** (callers may not handle it) |
| Operation removed or renamed | **breaking** |
| Error type added | non-breaking (warning) |

Version bump: non-breaking → minor, breaking → major. `codemap approve <Port>` writes the new
version and hash to `ports.lock`. The PR diff on `ports.lock` makes contract changes explicit.

### 7.4 Where check run
- Claude Code `PostToolUse` hook on Edit/Write → `codemap check --changed` (fast, touched files only).
- Claude Code `Stop` hook → `codemap render` + `codemap check --changed` (uncommitted changes;
  a map change forces a full check). Blocks once per stop so Claude fixes or reports it.
- Git pre-commit hook.
- CI: `codemap check --changed --base origin/<base>` checks every file the branch changed. (A GitHub Action
  that also posts the before/after Mermaid PR comment, §10, is still planned.)
- Workflow steps (`workflow:` in config, D22): at the moments a repo names (a skill starting, a plan
  written, `gh pr create`), `changed`, `plan-architecture` and `task-components` run, warning or blocking.

---

## 8. Adapters (language adapters)

### 8.1 Contract
An adapter is an **executable** that speaks JSON over stdin/stdout. It runs a tool its language already has
and converts the output (D30); the user installs that tool in their project.

```
codemap-adapter-<lang> describe
  → { "contract": 1, "language": "ruby", "commands": ["edges","signatures","routes","tables"] }

codemap-adapter-<lang> edges --root <dir> [--files <f>...]
  → [{ "from": "app/orders/checkout.rb", "to": "app/models/charge.rb", "kind": "constant", "line": 48 }]

codemap-adapter-<lang> signatures --file <f> --symbol <name>
  → [{ "name": "charge", "params": [{ "name": "customer_id", "kind": "keyreq" }], "arity": 1 }]

codemap-adapter-<lang> routes --root <dir>
  → [{ "verb": "POST", "path": "/api/v1/charges", "handler_file": "app/controllers/api/charges_controller.rb" }]

codemap-adapter-<lang> tables --root <dir>
  → [{ "file": "app/models/charge.rb", "tables": ["charges"], "access": "model" }]

codemap-adapter-<lang> messages --root <dir>
  → [{ "file": "...", "message": "charge.succeeded", "role": "publish" }]
```

- Output validated against `@codemap/contract` JSON schema.
- Core merges output from multiple adapters (polyglot repos).
- `line` is optional in `edges` (absent or 0: the tool doesn't report it); findings then name only the file.
- `describe` may say `"needsBuild": true` when the adapter reads compiled code. Checks of edits in progress (the
  hooks, `--files`, `--changed` without `--base`) leave it out with a `skipped` warning, since it would report on the
  last build. Full checks and `--base` run it, so CI must build first.
- Adapters declare `commands` they support; checks skip rules a adapter can't serve.

### 8.2 Per-language notes
| Adapter | Edges | Notes |
|---|---|---|
| **Ruby** | Constant references resolved to files via Zeitwerk conventions (Prism parser) | No `require`s in Rails. Must handle Rails magic: `has_many`/`belongs_to`/`has_one` → model constants, `constantize`, `send` (best-effort, flagged). Optional precise mode: generate temporary Packwerk `package.yml` from the map, run `packwerk check`, map back. |
| **Elixir** | `mix xref graph --format json` (Mix 1.19+) | File-level compile/runtime deps for free, without lines. |
| **Python** | `ast`, in Python's standard library | Every import with its line; module names are mapped to files from the project's layout, without running it. |
| **Node/TS** | TS compiler API | Every import with its line, resolved through each package's tsconfig. |

### 8.3 Distribution
- Adapters are released from the `codemap-adapters` repo (D16), whose `index.json` lists each version with its
  download, checksum and contract version. Codemap's own installer includes none.
- `codemap adapters install` puts the newest version each repo's `.codemap/config.yaml` allows into a global cache,
  `~/.codemap/adapters/<lang>@<version>/`, shared across repos. Naming adapters (`install node ruby@^0.1`) works
  outside a repo too. A download that doesn't match its checksum isn't installed. `CODEMAP_ADAPTERS_INDEX` (a URL or
  a file) replaces the index, for a mirror.
- Each adapter's CI runs the `@codemap/contract` conformance suite, `codemap-conformance` (see `packages/contract/README.md`).

---

## 9. Components of Codemap itself

### 9.1 `@codemap/core` (CLI: `codemap`)
TypeScript. Map model, file format parser/serialiser, Mermaid renderer, checks, adapter runner,
breaking-change classifier, interface generators. Imported by both plugin and editor.

Commands:
```
codemap init              # detect adapters, create .codemap/, bootstrap components for an existing repo
codemap open [id]         # the editor, on a container (L2) or component (L3), or a change; --level 2 for the containers view
codemap brief [<id>]      # the map grouped by container, or one component's brief; a container's ID or name
                          # gives its components and its declared lines in and out, by the container at the other end
codemap check             # checks
codemap render            # regenerate all Mermaid blocks + generated interface files
codemap diff [ref]        # semantic map diff vs a git ref
codemap approve <Port>    # bump version + update ports.lock
codemap baseline          # freeze current violations
codemap plan              # print/emit the pending change plan
codemap adapters install [<name>[@<range>]...]
                          # download the adapters listed in config, or the ones named (§8.3)
codemap brief <c> --internal [--depth <n|files>] [--grouping <file> [--write]]
                          # structure inside a component from its references (hubs, loops, layers,
                          # entry points, tests), by folder past 60 code files (--depth to change);
                          # with a grouping, what nested components would take
                          # and the lines the code needs; --write writes it if it's clean
codemap open --describe <c> [--grouping <file>] [--wait]
                          # the editor's Describe dialog on a component, with a proposal if given;
                          # --wait until the engineer writes or dismisses it, then print what was written
codemap brief --change <id> --format doc
                          # a plan's Architecture section: link, diagram, impact table, digest (D23)
codemap mark-built <component>[#<goal>]
                          # record it built once its files pass checks; closes the change after its last goal
codemap workflow [list|try|check|hook]
                          # the repo's workflow steps (D22): list them, preview one, run one check,
                          # or run them for a Claude Code hook
```

### 9.2 `@codemap/plugin` (Claude Code plugin)
- **Architecture skill** — rules for the agent:
  - Never edit generated Mermaid or generated interface files.
  - Never add a line or change a port to make checks pass; refactor or propose.
  - On `.codemap/pending/plan.json`: implement the plan, run `codemap check`, report.
  - After any edit to `docs/arch/**`: run `codemap render`.
- **Hooks:** `PostToolUse` (Edit/Write) → `codemap check --changed`; `Stop` → full check + render;
  `SessionStart` → an index of the components; `UserPromptSubmit` → the briefs of the components the prompt
  is about (named, or owning a path it mentions), each once per session. Claude loads other areas
  with `codemap brief <component>` as the work reaches them, never the whole map by default. The `Stop` hook also hands back changed files no component covers,
  with where each component's code lives, so they're moved into place before the work ends. Any planning skill (e.g. an epic planner) gets the
  architecture this way, and `codemap brief <component>` can be handed to it directly.
- **Commands:** `/codemap open`, `/codemap check`, `/codemap plan`, `/codemap init`, `/codemap:describe
  <component>` (proposes nested components for the structure the code already has; D21).
- **MCP server (optional):** `which_component(file)`, `get_port(name)`, `list_lines(component)`,
  `check(files)` — lets the agent query the map instead of reading YAML.

### 9.3 `@codemap/editor` (Electron)
Same launch pattern as draftflow:
- `/codemap open` launches it bound to the repo and the active Claude Code session; shows the
  current pending plan if any.
- Opened standalone (double-click): pick a repo; edits files; the plan is picked up next session.
- Watches `docs/arch/**` and `.codemap/**` so agent changes appear live.

### 9.4 `@codemap/contract`
Adapter JSON schemas, TypeScript types, conformance suite (fixtures + expected output).

---

## 10. GitHub integration
- Every map `.md` renders on GitHub via its generated Mermaid block.
- Generated Mermaid uses `classDef`/`linkStyle` to mark state: changed components, breaking-change ports
  (orange), non-breaking-change ports (blue), dragons.
- GitHub Action: on PR, run `codemap check`, post a **before / after** Mermaid comment with
  changed components and lines highlighted and breaking changes labelled.

---

## 11. Editor UI

Mockups: three directions on the design canvas
(A · Canvas + Inspector, B · Contract change review, C · Interface-first view).

### 11.1 Layout (A)
- **Top bar:** repo/map path, status chips (breaking changes pending, violations), Run checks,
  Send plan to Claude Code.
- **Left sidebar:** component tree (nested), component file counts, **Unmapped** bucket (drag files onto components).
- **Canvas:** pan, zoom, fit, minimap, snap-to-grid, auto-layout (React Flow).
- **Right inspector** (selection-dependent), tabs:
  - **Files:** `covers` globs + single files, add/remove, live match count.
  - **Ports:** port list; contract editor (operations, inputs, outputs, errors).
  - **Health:** violations + baseline count for this component.
- **Bottom bar:** latest check result, sync status.

### 11.2 Interactions
- **Create component:** toolbar or double-click canvas → choose kind → name → map files.
- **Reuse component:** drag an existing component from the sidebar (from another map level).
- **Map files:** glob input, file picker, or drag from Unmapped. Live preview of matched files.
- **Ports render as handles on component borders:** inbound on the left, outbound on the right.
- **Planned connections:** dragging from one component's handle to another's opens "Connect components" when
  at least one end is planned, or either end has open goals: direction (with Reverse), the port (preset
  when dropped on a port handle), the goal it's for (between built components) and a required "what does
  this connection mean?" note. Other lines between built components can't be drawn; they come from the code.
  Virtual containers connect the same way, open or closed; Ungrouped and whole codebases can't be connected.
- **Goals:** a component's inspector lists its open goals (add, edit, pick a change, copy
  `/codemap:build <component>#<goal>`, remove as built or dropped) and each goal's connections.
- **Changes:** the sidebar lists changes; selecting one lights up its goals and lines on the canvas, and
  the inspector shows where it came from, its notes ("Before you design": context and questions, each
  question answerable in place; "Review": Claude's findings, ticked off when dealt with; "Done, back to
  Claude" while a Claude session waits on it), its goals (each
  with what it needs and a "Build" that copies `/codemap:build <ref>`) and design, with "Copy brief" (for the planner) and, once no goals are left,
  "Finish change". A line's note can be edited from its inspector; planned
  connections can be removed there.
- **Visual states:** solid = declared & present; dashed = declared, not yet in code; purple dotted =
  planned connection (labelled with its port, else its note);
  red dashed = violation (undeclared dependency, with ref count); orange = breaking change pending;
  blue = non-breaking change pending; line thickness = number of references.
- **Expand in place:** double-click a container to show its components inside it; a component with
  nested components shows them with its › or Space (§11.5).
- **Edit a component:** double-click it. The inspector opens on its edit form (and is shown if it was hidden);
  another repo's component shows its summary, since it's edited in its own repo.

### 11.3 Contract change review (B)
- Counts: breaking changes, non-breaking changes, impacted call sites.
- Side-by-side locked vs proposed contract.
- Each change labelled BREAKING / NON-BREAKING with a one-line reason.
- Blast radius: affected components and call sites (file:line).
- Plan preview for Claude Code.
- Actions: Approve breaking changes & send plan · Keep non-breaking changes only (minor bump) · Discard.

### 11.4 Interface-first view (C)
- Toggle: Components / Ports / Files.
- Ports grouped by status (changed, in sync).
- Map labels each line with its port and status.
- Problems panel with checks output, `ports.lock`, filterable.
- Architecture style selector (Hexagonal, Layered) used as a hint for the architecture skill.

### 11.5 Levels and navigation

The canvas is the system (L2), with containers expanded in place (D25): an open container grows where it
sits and holds its components (L3), laid out as its own view would lay them out. Several can be open at once.
A container can also be shown on its own, `{ level: 3, focus }`, for one too big to work on beside the rest.

- **Top bar:** a breadcrumb (`System › monolith › Billing › Invoicing` in a container's own view; every part
  but the last is a link), a level chip (`L2 · Containers` / `L3 · Components`), and **Expand all** /
  **Collapse all** on the system canvas. The primary action is **+ New…** (a component, a container or another repo), or **+ New component**
  while you work inside an open container (it goes in that container) or in a container's own view.
- **Opening and closing:** double-click, Enter or the card's ▸ opens a container in place and brings it into
  view; ▾, double-click or Enter closes it. Esc goes from a selected component up to its container, then
  closes the container. Neighbouring cards make room and other boxes are pushed aside, keeping their order;
  boxes glide to their new places (220 ms) and lines reappear once they land; reduced motion jumps. A
  component with nested components shows them inside it the same way (its ›, Enter or Space);
  double-clicking it edits it.
- **Deleting:** **Delete** in the inspector, ⌘⌫ or the Delete key, on a component or a virtual container. The dialog
  lists the map files and lines that go; source files stay and become unmapped. For the components inside, choose
  **Keep them** (the default: they move up a level) or **Delete them too**.
- **No overlaps:** when a box grows, those in its way move right (if they were beside it) or down (if below),
  and push on what they'd land on. This is worked out each time from the saved positions and not saved itself,
  so closing the box puts the others back. Boxes saved on top of each other are drawn apart too.
- **Going to things:** selecting a component anywhere else (the System tree, a line in the inspector, ⌘K, a
  focus request) opens the container that holds it, and the components it's nested in, then selects it.
  Enter on a component with nothing nested, or ⌘O, opens its code (§11.7).
- **Too big to read:** when a box opened in place can't be read whole on the canvas (it would need a zoom under
  0.6), a pill offers **Focus** on it; ⌘↓ on a selected container, or a component with nested ones, does the same.
- **Focus:** the container inspector's **Focus** shows the container on its own: a band naming it, its
  components inside, neighbours outside as ghosts (§11.6). Esc, Backspace, ⌘↑ or the breadcrumb goes back to
  the system canvas with that container open and selected. Enter or ⌘↓ there drills into a
  component with nested components.
- **Sidebar:** **System** lists codebases, their containers (dashed icon for virtual ones), then components.
  Clicking a container opens it in place; clicking a component goes to it.
- **Full canvas:** the buttons at each end of the top bar hide or show the sidebar (⌘B) and the inspector
  (⌘⌥B); ⌘\ hides both, or brings both back. The choice is remembered on this machine. **Unmapped** is scoped to the
  view in a container's own view.
- **Starting view:** everything closed. A target from `codemap open <id>` opens its container and selects
  it (a change opens the containers holding what it touches); else, from a Claude session, the component
  that changed last; else the last view (`.codemap/view.json`, per machine); `--level 2` is the system with
  everything closed.
- **Layout:** `.codemap/layout.json` keeps positions per view, keyed `system` for the system canvas and by
  container (or component) ID inside it. A component dragged in an open container is saved under its
  container's key, in that view's coordinates, so it sits in the same place in both.
- **Resizing:** a selected component's box can be resized by its right edge, bottom edge or corner grip. The
  size is kept per component in `layout.json` under `@sizes`, the same in every view, and a box is never drawn
  smaller than its content or what's nested in it. While a box is resized, the boxes to its right and below
  move to make room, and the box it sits in grows to hold it, which makes room round that box in turn, up to an
  open container. Moved top-level boxes keep their new places. Double-clicking the corner grip goes back to
  the size its content gives it. On the system canvas, closed container cards and the top-level database,
  queue and external cards resize the same way (never under the default card size), and a card in a frame
  grows its frame; an open container is always as big as what's drawn inside it, and is its saved size again
  when closed.
- **Zoom** never changes level. Below 0.5, cards show labels and badges only and lines lose their labels;
  from 1.2 they add ports and descriptions. In a container's own view, zooming out past fit offers
  `↑ Back to system`.

### 11.6 L2 and L3 views

- **System canvas (L2):** a carved codebase is a frame in its codebase colour holding dashed virtual container cards and
  Ungrouped; a codebase that is one container is a solid card (a new map's offers `+ Add codebase`). Other
  codebases, externals and queues sit to the right, databases below. Lines are the roll-up: one per
  container pair, thickness by references, labelled with the count, a single line's `via`, or `✕ n` for
  undeclared references. A line with an end inside an open container is drawn to that component instead,
  as at L3. Selecting a container shows its boundary, components, rolled-up lines and live changes, with
  **Show components** / **Close** and **Focus**; selecting a rolled-up line lists the L3 lines behind it.
- **A container's own view (L3, Focus):** the focus is drawn as a band (its name, `virtual container in <codebase>`), its components inside,
  and neighbours outside as ghosts: callers on the left, callees on the right, each the other end's
  container, database, queue or external (or, inside the same container, the component where the paths
  split). Clicking a ghost selects it; double-clicking drills there. A box with nested components shows
  `▸ n` and a chevron to peek.

### 11.7 Code (L4)

The level below L3 is code, opened in the engineer's own editor: ⌘O, Enter on a component with nothing
nested, or the inspector's **Open in editor**. It opens the component's folder when its covers are one
folder, else its files (up to 20; past that, the folder with most of them, with a notice). Files in
findings open at the line. The editor is `editor` in `.codemap/config.yaml`, else `$VISUAL`, then `$EDITOR`
(skipping terminal editors), else the OS default; the main process runs it.

---

## 12. Monolith adoption workflow (flagship use case)

For a codebase with no defined boundaries (e.g. a Rails monolith without Packwerk):

1. **`codemap init`** — adapter builds the reference graph; Claude proposes components by clustering
   folders + references. Rails folders are layered by type (`models/`, `controllers/`), so components
   must cut across folders — `covers` with globs **and** single files handles this.
2. **Observe mode** — components drawn and mapped, no enforcement. Canvas shows **actual** edges,
   thickness = reference count.
3. **Baseline** — `codemap baseline` freezes current violations. Existing mess passes; new
   mess fails.
4. **Ratchet** — the agent burns down the baseline one line at a time
   ("route Orders → Payments internals through `ChargeCustomer`"). The map turns green.
