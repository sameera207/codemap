# Portolan — Roadmap

Build order is chosen so each milestone is useful on its own. Soundings alone already pay off on
a Ruby monolith before any UI exists.

See [SPEC.md](./SPEC.md) for details and [DECISIONS.md](./DECISIONS.md) for rationale.

---

## v1 dogfood cut (done)

The thin slice needed to build Portolan with Portolan, running locally (no CI yet):

- [x] Core + CLI: chart parser, ownership, validation, Mermaid render, soundings
      (boundary, library, external, overlap, uncharted, stale cover, Mermaid out of date),
      `check --changed/--files/--strict/--format json`, `render`, `which`, `chart`, `init`, `open`
- [x] Contract: `describe` / `edges` / `signatures` schemas, TS types, validators
- [x] Node pilot: edges (TS compiler API, workspace packages mapped to source), signatures
- [x] Plugin: rutter skill, `PostToolUse` + `Stop` soundings hooks, `/portolan:check|open|init`,
      local marketplace
- [x] Read-only editor: canvas (auto-layout, nested boxes, ports as handles, line states,
      ref-count thickness), box tree + Uncharted, inspector (files/ports/health), live updates
- [x] `pnpm install:local`: pinned CLI + pilot in `~/.portolan`
- [x] Portolan's own chart in `docs/arch/`
- [x] Fixture repo with known violations; Vitest suites

Not in the cut: port surface check (§7.1 #2), baseline, conformance suite runner, CI,
editing in the editor, `plan.json` handoff, MCP server.

## M0 — Foundations (this repo)
- [x] Monorepo scaffold (pnpm, Turborepo, Changesets)
- [x] Align `packages/core` types with the spec (Box kinds, Port as separate entity, RhumbLine `via`) — D8, D10
- [x] Add test runner (Vitest) to the Turbo pipeline
- [ ] Lint
- [ ] CI: build + test on PR

## M1 — Chart model & renderer (`@portolan/core`)
- [x] Parse `docs/arch/**` box files (frontmatter) into a chart model; box ID = folder path
- [x] Parse port files (`ports/*.yaml`) + type system
- [x] Validate: overlap, stale covers, unknown references
- [x] Glob ownership resolver (`covers`, negations, single files) → `fileToBox` map
- [x] Mermaid renderer per box `.md` + `system.md` (shapes per kind, `classDef` states)
- [x] Preserve human notes; rewrite only between `portolan:generated` markers
- [x] `portolan render` + "Mermaid out of date" check
- [x] Dogfood: `docs/arch/` for Portolan itself in the new format

## M2 — Contract + reference Node pilot
- [x] `@portolan/contract`: JSON schemas for `describe`, `edges`, `signatures` (`routes`, `tables`, `messages` to come)
- [ ] Conformance suite (fixtures + expected outputs), runnable from any pilot's CI
- [x] Pilot runner in core: spawn, timeout, validate, merge multi-pilot output
- [x] `adapters/node`: `describe`, `edges` (TS compiler API), `signatures`

## M3 — Soundings v1
- [x] Boundary check (undeclared rhumb lines)
- [ ] Port surface check
- [x] Uncharted / overlap / stale cover
- [x] `portolan check [--changed] [--strict] [--format json]`
- [ ] Baseline: `portolan baseline`, legacy violations don't fail
- [x] Fixture repo: Node sample with known violations

## M4 — Ruby pilot (`portolan-pilot-ruby`, separate repo)
- [ ] Gem skeleton + executable `portolan-pilot-ruby`
- [ ] Prism-based constant reference extraction
- [ ] Zeitwerk resolution (autoload paths, namespaces → files)
- [ ] Rails associations (`has_many`, `belongs_to`, `has_one`, `through`)
- [ ] Flag unresolvable dynamic dispatch (`send`, `constantize`)
- [ ] `signatures` (method name, arity, kwargs)
- [ ] Passes `@portolan/contract` conformance in CI
- [ ] **Milestone demo:** observe + baseline on the real monolith

## M5 — Claude Code plugin (`@portolan/plugin`)
- [ ] Plugin manifest; pilot manager (`portolan pilots install`, global cache)
- [ ] `/portolan init` — detect pilots, create `.portolan/`, propose boxes from reference graph
- [x] Hooks: `PostToolUse` → `check --files <edited>`; `Stop` → render + `check --changed`
- [x] Rutter skill (SPEC §9.2 rules)
- [ ] Plan execution from `.portolan/pending/plan.json`
- [ ] `/portolan check`, `/portolan plan`
- [ ] Optional MCP server: `which_box`, `get_port`, `list_lines`, `check`

## M6 — Ports & contracts
- [ ] Interface generators: TS, Python, Elixir, Ruby (+ RBS)
- [ ] "Generated interface edited" check
- [ ] Implementation conformance (compiler-backed for TS/Py/Ex; pilot `signatures` for Ruby)
- [ ] Drift/shoal classifier (SPEC §7.3)
- [ ] `ports.lock` + `portolan approve`
- [ ] Semantic diff: `portolan diff <ref>`

## M7 — Editor (`@portolan/editor`)
- [ ] Electron shell; launch via `/portolan open` and standalone (draftflow pattern)
- [ ] Canvas: pan/zoom/fit/minimap/auto-layout (React Flow); layout in `.portolan/layout.json`
- [ ] Box tree + Uncharted bucket (drag to assign; one-click "new box with this file/folder" done)
- [x] Rename boxes (label) and edit descriptions from the inspector
- [x] Create boxes (name, ID, kind, parent, description) and edit `covers` with live match count,
      overlap preview, file/folder picker, Finder drop and uncharted suggestions
- [x] Delete boxes (chart folder + lines to it; source files stay and become uncharted)
- [x] Move boxes inside others (Edit form or sidebar drag); folder and every ID reference follow
- [x] Planned boxes: `status: planned` + `goal`, created and edited in the editor, built by
      Claude with `/portolan:build <id>` (proposes files, ports and lines; marks built when clear)
- [x] `portolan brief [box]` + context hooks: a box index at session start, and the briefs of the
      area a prompt is about (named boxes, mentioned paths), so any planning skill works in context; editor **Copy brief** alongside **Build with Portolan**; the Stop hook hands
      back changed files no box covers so Claude moves them into place
- [ ] Edit kinds; rename box IDs
- [ ] Ports as border handles; port-to-port rhumb lines
- [ ] Port contract editor
- [ ] Soundings overlay (violation, drift, shoal states; thickness = ref count)
- [ ] Contract change review screen (approve shoal / keep drifts / discard)
- [ ] Write `.portolan/pending/plan.json`; file watching for live agent changes

## M8 — Kinds beyond `component`
- [ ] `database` (table ownership) — highest value on the monolith
- [ ] `external` (SDK import restriction)
- [ ] `http_api` (routes diff, OpenAPI export)
- [ ] `library`, `job`, `queue`

## M9 — More pilots + GitHub
- [ ] `portolan-pilot-elixir` (`mix xref`)
- [ ] `portolan-pilot-python` (`ast`)
- [ ] GitHub Action: soundings + before/after Mermaid PR comment
- [ ] Move `adapters/node` to `portolan-pilot-node` once the contract is stable
