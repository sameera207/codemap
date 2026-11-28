# Portolan — Roadmap

Build order is chosen so each milestone is useful on its own. Soundings alone already pay off on
a Ruby monolith before any UI exists.

See [SPEC.md](./SPEC.md) for details and [DECISIONS.md](./DECISIONS.md) for rationale.

---

## M0 — Foundations (this repo)
- [x] Monorepo scaffold (pnpm, Turborepo, Changesets)
- [ ] Align `packages/core` types with the spec (Box kinds, Port as separate entity, RhumbLine `via`) — D8, D10
- [ ] Add test runner (Vitest) + lint to the Turbo pipeline
- [ ] CI: build + test on PR

## M1 — Chart model & renderer (`@portolan/core`)
- [ ] Parse `docs/arch/**` box files (frontmatter) into a chart model; box ID = folder path
- [ ] Parse port files (`ports/*.yaml`) + type system
- [ ] Validate: overlap, stale covers, unknown references
- [ ] Glob ownership resolver (`covers`, negations, single files) → `fileToBox` map
- [ ] Mermaid renderer per box `.md` + `system.md` (shapes per kind, `classDef` states)
- [ ] Preserve human notes; rewrite only between `portolan:generated` markers
- [ ] `portolan render` + "Mermaid out of date" check
- [ ] Dogfood: `docs/arch/` for Portolan itself in the new format

## M2 — Contract + reference Node pilot
- [ ] `@portolan/contract`: JSON schemas for `describe`, `edges`, `signatures`, `routes`, `tables`, `messages`
- [ ] Conformance suite (fixtures + expected outputs), runnable from any pilot's CI
- [ ] Pilot runner in core: spawn, timeout, validate, merge multi-pilot output
- [ ] `adapters/node`: `describe`, `edges` (TS compiler API or dependency-cruiser), `signatures`

## M3 — Soundings v1
- [ ] Boundary check (undeclared rhumb lines)
- [ ] Port surface check
- [ ] Uncharted / overlap / stale cover
- [ ] `portolan check [--changed] [--strict] [--format json]`
- [ ] Baseline: `portolan baseline`, legacy violations don't fail
- [ ] Fixture repo: Node sample with known violations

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
- [ ] Hooks: `PostToolUse` → `check --changed`; `Stop` → full check + render
- [ ] Rutter skill (SPEC §9.2 rules; plan execution from `.portolan/pending/plan.json`)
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
- [ ] Box tree + Uncharted bucket (drag to assign)
- [ ] Create/edit boxes, kinds, `covers` with live match count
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
