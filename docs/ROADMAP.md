# Codemap — Roadmap

Build order is chosen so each milestone is useful on its own. Soundings alone already pay off on
a Ruby monolith before any UI exists.

See [SPEC.md](./SPEC.md) for details and [DECISIONS.md](./DECISIONS.md) for rationale.

---

## v1 dogfood cut (done)

The thin slice needed to build Codemap with Codemap, running locally (no CI yet):

- [x] Core + CLI: chart parser, ownership, validation, Mermaid render, soundings
      (boundary, library, external, overlap, uncharted, stale cover, Mermaid out of date),
      `check --changed/--files/--strict/--format json`, `render`, `which`, `chart`, `init`, `open`
- [x] Contract: `describe` / `edges` / `signatures` schemas, TS types, validators
- [x] Node pilot: edges (TS compiler API, workspace packages mapped to source), signatures
- [x] Plugin: rutter skill, `PostToolUse` + `Stop` soundings hooks, `/codemap:check|open|init`,
      local marketplace
- [x] Read-only editor: canvas (auto-layout, nested boxes, ports as handles, line states,
      ref-count thickness), box tree + Uncharted, inspector (files/ports/health), live updates
- [x] `pnpm install:local`: pinned CLI + pilot in `~/.codemap`
- [x] Codemap's own chart in `docs/arch/`
- [x] Fixture repo with known violations; Vitest suites

Not in the cut: port surface check (§7.1 #2), baseline, conformance suite runner, CI,
editing in the editor, `plan.json` handoff, MCP server.

## M0 — Foundations (this repo)
- [x] Monorepo scaffold (pnpm, Turborepo, Changesets)
- [x] Align `packages/core` types with the spec (Box kinds, Port as separate entity, RhumbLine `via`) — D8, D10
- [x] Add test runner (Vitest) to the Turbo pipeline
- [ ] Lint
- [ ] CI: build + test on PR

## M1 — Chart model & renderer (`@codemap/core`)
- [x] Parse `docs/arch/**` box files (frontmatter) into a chart model; box ID = folder path
- [x] Parse port files (`ports/*.yaml`) + type system
- [x] Validate: overlap, stale covers, unknown references
- [x] Glob ownership resolver (`covers`, negations, single files) → `fileToBox` map
- [x] Mermaid renderer per box `.md` + `system.md` (shapes per kind, `classDef` states)
- [x] Preserve human notes; rewrite only between `codemap:generated` markers
- [x] `codemap render` + "Mermaid out of date" check
- [x] Dogfood: `docs/arch/` for Codemap itself in the new format

## M2 — Contract + reference Node pilot
- [x] `@codemap/contract`: JSON schemas for `describe`, `edges`, `signatures` (`routes`, `tables`, `messages` to come)
- [ ] Conformance suite (fixtures + expected outputs), runnable from any pilot's CI
- [x] Pilot runner in core: spawn, timeout, validate, merge multi-pilot output
- [x] `adapters/node`: `describe`, `edges` (TS compiler API), `signatures`

## M3 — Soundings v1
- [x] Boundary check (undeclared rhumb lines)
- [ ] Port surface check
- [x] Uncharted / overlap / stale cover
- [x] `codemap check [--changed] [--strict] [--format json]`
- [ ] Baseline: `codemap baseline`, legacy violations don't fail
- [x] Fixture repo: Node sample with known violations

## M4 — Ruby pilot (`codemap-pilot-ruby`, separate repo)
- [ ] Gem skeleton + executable `codemap-pilot-ruby`
- [ ] Prism-based constant reference extraction
- [ ] Zeitwerk resolution (autoload paths, namespaces → files)
- [ ] Rails associations (`has_many`, `belongs_to`, `has_one`, `through`)
- [ ] Flag unresolvable dynamic dispatch (`send`, `constantize`)
- [ ] `signatures` (method name, arity, kwargs)
- [ ] Passes `@codemap/contract` conformance in CI
- [ ] **Milestone demo:** observe + baseline on the real monolith

## M5 — Claude Code plugin (`@codemap/plugin`)
- [ ] Plugin manifest; pilot manager (`codemap pilots install`, global cache)
- [ ] `/codemap init` — detect pilots, create `.codemap/`, propose boxes from reference graph
- [x] Hooks: `PostToolUse` → `check --files <edited>`; `Stop` → render + `check --changed`
- [x] Rutter skill (SPEC §9.2 rules)
- [ ] Plan execution from `.codemap/pending/plan.json`
- [ ] `/codemap check`, `/codemap plan`
- [ ] Optional MCP server: `which_box`, `get_port`, `list_lines`, `check`

## M6 — Ports & contracts
- [ ] Interface generators: TS, Python, Elixir, Ruby (+ RBS)
- [ ] "Generated interface edited" check
- [ ] Implementation conformance (compiler-backed for TS/Py/Ex; pilot `signatures` for Ruby)
- [ ] Drift/shoal classifier (SPEC §7.3)
- [ ] `ports.lock` + `codemap approve`
- [ ] Semantic diff: `codemap diff <ref>`

## M7 — Editor (`@codemap/editor`)
- [ ] Electron shell; launch via `/codemap open` and standalone (draftflow pattern)
- [ ] Canvas: pan/zoom/fit/minimap/auto-layout (React Flow); layout in `.codemap/layout.json`
- [ ] Box tree + Uncharted bucket (drag to assign; one-click "new box with this file/folder" done)
- [x] Rename boxes (label) and edit descriptions from the inspector
- [x] Create boxes (name, ID, kind, parent, description) and edit `covers` with live match count,
      overlap preview, file/folder picker, Finder drop and uncharted suggestions
- [x] Delete boxes (chart folder + lines to it; source files stay and become uncharted)
- [x] Move boxes inside others (Edit form or sidebar drag); folder and every ID reference follow
- [x] Planned boxes: `status: planned` + `goal`, created and edited in the editor, built by
      Claude with `/codemap:build <id>` (proposes files, ports and lines; marks built when clear)
- [x] `codemap brief [box]` + context hooks: a box index at session start, and the briefs of the
      area a prompt is about (named boxes, mentioned paths), so any planning skill works in context; editor **Copy brief** alongside **Build with Codemap**; the Stop hook hands
      back changed files no box covers so Claude moves them into place
- [ ] Edit kinds; rename box IDs
- [ ] Ports as border handles; port-to-port rhumb lines
- [ ] Port contract editor
- [ ] Soundings overlay (violation, drift, shoal states; thickness = ref count)
- [ ] Contract change review screen (approve shoal / keep drifts / discard)
- [ ] Write `.codemap/pending/plan.json`; file watching for live agent changes

## M8 — Kinds beyond `component`
- [ ] `database` (table ownership) — highest value on the monolith
- [ ] `external` (SDK import restriction)
- [ ] `http_api` (routes diff, OpenAPI export)
- [ ] `library`, `job`, `queue`

## M9 — More pilots + GitHub
- [ ] `codemap-pilot-elixir` (`mix xref`)
- [ ] `codemap-pilot-python` (`ast`)
- [ ] GitHub Action: soundings + before/after Mermaid PR comment
- [ ] Move `adapters/node` to `codemap-pilot-node` once the contract is stable
