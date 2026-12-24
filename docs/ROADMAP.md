# Codemap — Roadmap

Build order is chosen so each milestone is useful on its own. Checks alone already pay off on
a Ruby monolith before any UI exists.

See [SPEC.md](./SPEC.md) for details and [DECISIONS.md](./DECISIONS.md) for rationale.

---

## v1 dogfood cut (done)

The thin slice needed to build Codemap with Codemap, running locally (no CI yet):

- [x] Core + CLI: map parser, ownership, validation, Mermaid render, checks
      (boundary, library, external, overlap, unmapped, stale cover, Mermaid out of date),
      `check --changed/--files/--strict/--format json`, `render`, `which`, `map`, `init`, `open`
- [x] Contract: `describe` / `edges` / `signatures` schemas, TS types, validators
- [x] Node adapter: edges (TS compiler API, workspace packages mapped to source), signatures
- [x] Plugin: architecture skill, `PostToolUse` + `Stop` check hooks, `/codemap:check|open|init`,
      local marketplace
- [x] Read-only editor: canvas (auto-layout, nested components, ports as handles, line states,
      ref-count thickness), component tree + Unmapped, inspector (files/ports/health), live updates
- [x] `pnpm install:local`: pinned CLI + adapter in `~/.codemap`
- [x] Codemap's own map in `docs/arch/`
- [x] Fixture repo with known violations; Vitest suites

Not in the cut: port surface check (§7.1 #2), baseline, conformance suite runner, CI,
editing in the editor, `plan.json` handoff, MCP server.

## M0 — Foundations (this repo)
- [x] Monorepo scaffold (pnpm, Turborepo, Changesets)
- [x] Align `packages/core` types with the spec (Component kinds, Port as separate entity, Line `via`) — D8, D10
- [x] Add test runner (Vitest) to the Turbo pipeline
- [ ] Lint
- [ ] CI: build + test on PR

## M1 — Map model & renderer (`@codemap/core`)
- [x] Parse `docs/arch/**` component files (frontmatter) into a map model; component ID = folder path
- [x] Parse port files (`ports/*.yaml`) + type system
- [x] Validate: overlap, stale covers, unknown references
- [x] Glob ownership resolver (`covers`, negations, single files) → `fileToComponent` map
- [x] Mermaid renderer per component `.md` + `system.md` (shapes per kind, `classDef` states)
- [x] Preserve human notes; rewrite only between `codemap:generated` markers
- [x] `codemap render` + "Mermaid out of date" check
- [x] Dogfood: `docs/arch/` for Codemap itself in the new format

## M2 — Contract + reference Node adapter
- [x] `@codemap/contract`: JSON schemas for `describe`, `edges`, `signatures` (`routes`, `tables`, `messages` to come)
- [x] Conformance suite (`codemap-conformance`: a sample project + expected output), runnable from any adapter's CI
- [x] Adapter runner in core: spawn, timeout, validate, merge multi-adapter output
- [x] Node adapter (now in `codemap-adapters`): `describe`, `edges` (TS compiler API), `signatures`

## M3 — Checks v1
- [x] Boundary check (undeclared lines)
- [ ] Port surface check
- [x] Unmapped / overlap / stale cover
- [x] `codemap check [--changed] [--strict] [--format json]`
- [ ] Baseline: `codemap baseline`, legacy violations don't fail
- [x] Fixture repo: Node sample with known violations

## M4 — Ruby adapter (`codemap-adapter-ruby`, in the `codemap-adapters` repo)
- [ ] Gem skeleton + executable `codemap-adapter-ruby`
- [ ] Prism-based constant reference extraction
- [ ] Zeitwerk resolution (autoload paths, namespaces → files)
- [ ] Rails associations (`has_many`, `belongs_to`, `has_one`, `through`)
- [ ] Flag unresolvable dynamic dispatch (`send`, `constantize`)
- [ ] `signatures` (method name, arity, kwargs)
- [x] Passes the `@codemap/contract` conformance suite (`pnpm test`)
- [ ] **Milestone demo:** observe + baseline on the real monolith

## M5 — Claude Code plugin (`@codemap/plugin`)
- [ ] Plugin manifest; adapter manager (`codemap adapters install`, global cache)
- [ ] `/codemap init` — detect adapters, create `.codemap/`, propose components from reference graph
- [x] Hooks: `PostToolUse` → `check --files <edited>`; `Stop` → render + `check --changed`
- [x] Architecture skill (SPEC §9.2 rules)
- [ ] Plan execution from `.codemap/pending/plan.json`
- [ ] `/codemap check`, `/codemap plan`
- [ ] Optional MCP server: `which_component`, `get_port`, `list_lines`, `check`
- [x] Workflow steps (D22): `workflow:` / `presets:` in config, run from hooks (tell and check);
  `codemap workflow` list / try / check; Spec Kit preset
- [x] Workflow contract (`docs/CONTRACT.md`); `codemap mark-built`; `brief --change --format doc` (D23);
  `check --changed --base <ref>` for CI
- [ ] Show workflow steps in the editor

## M6 — Ports & contracts
- [ ] Interface generators: TS, Python, Elixir, Ruby (+ RBS)
- [ ] "Generated interface edited" check
- [ ] Implementation conformance (compiler-backed for TS/Py/Ex; adapter `signatures` for Ruby)
- [ ] Breaking-change classifier (SPEC §7.3)
- [ ] `ports.lock` + `codemap approve`
- [ ] Semantic diff: `codemap diff <ref>`

## M7 — Editor (`@codemap/editor`)
- [ ] Electron shell; launch via `/codemap open` and standalone (draftflow pattern)
- [ ] Canvas: pan/zoom/fit/minimap/auto-layout (React Flow); layout in `.codemap/layout.json`
- [ ] Component tree + Unmapped bucket (drag to assign; one-click "new component with this file/folder" done)
- [x] Rename components (label) and edit descriptions from the inspector
- [x] Create components (name, ID, kind, parent, description) and edit `covers` with live match count,
      overlap preview, file/folder picker, Finder drop and unmapped suggestions
- [x] Delete components (map folder + lines to it; source files stay and become unmapped)
- [x] Move components inside others (Edit form or sidebar drag); folder and every ID reference follow
- [x] Planned components: `status: planned` + `goal`, created and edited in the editor, built by
      Claude with `/codemap:build <id>` (proposes files, ports and lines; marks built when clear)
- [x] `/codemap:describe <component>` + `codemap brief <component> --internal [--grouping]`: nested
      components for the structure a component's code already has, lines computed from its references (D21)
- [x] Describe in the editor: **Describe structure…** on a component groups its files into nested components,
      with the lines checked live and written from the code; `/codemap:describe` loads its proposal there
      (`codemap open --describe <c> --grouping <file> --wait`) for the engineer to adjust and write
- [x] Describe at scale: a collapsible folder tree in the dialog (assign a folder, open it for exceptions),
      references between folders rolled up from files; `brief --internal` by folder past 60 code files
      (`--depth <n|files>`)
- [x] `codemap brief [component]` + context hooks: a component index at session start, and the briefs of the
      area a prompt is about (named components, mentioned paths), so any planning skill works in context; editor **Copy brief** alongside **Build with Codemap**; the Stop hook hands
      back changed files no component covers so Claude moves them into place
- [ ] Edit kinds; rename component IDs
- [ ] Ports as border handles; port-to-port lines
- [ ] Port contract editor
- [ ] Checks overlay (violation, breaking and non-breaking change states; thickness = ref count)
- [ ] Contract change review screen (approve breaking changes / keep non-breaking only / discard)
- [ ] Write `.codemap/pending/plan.json`; file watching for live agent changes

## M8 — Kinds beyond `module`
- [ ] `database` (table ownership) — highest value on the monolith
- [ ] `external` (SDK import restriction)
- [ ] `http_api` (routes diff, OpenAPI export)
- [ ] `library`, `job`, `queue`

## M8.5 — Multi-repo maps ([spec](specs/multi-repo.md))
- [x] Workspaces: `workspace.yaml`, the machine's registry, `codemap workspace …`
- [x] Fetch only the map files of repos not checked out (any git host), cached per machine
- [x] Editor: first-run workspace, Settings → Repos, each repo's map on the system canvas, version shown
- [x] New container asks: a repo (path, URL, both, not yet) or an area; planned repos kept in the workspace
- [x] Lines between repos (`<codebase>:<id>`), `uses:` in `ports.lock`, the `cross-repo` check, Accept / Plan the fix
- [x] Changes across repos (`repos:` on a change), one repo at a time, PRs on request
- [x] GitHub extras: CODEOWNERS suggests whose a repo is; PR state on a change
- [x] `codemap move-to-repo` moves a hub map's label components into the repo's own map
- [ ] Open and link PRs from the editor; a CI step that collects every repo's outbound lines

## M9 — More adapters + GitHub
- [x] Contract: optional `line`, `needsBuild` for adapters that read compiled code (D30)
- [x] `codemap-adapters` repo (D16): the Node and Ruby adapters moved there with their history, off this repo's map
- [x] `codemap adapters install`; Codemap's installer no longer includes adapters
- [x] Releases include the contract package, for the adapters repo's conformance tests
- [ ] Publish the contract to npm, once others write adapters (`@codemap` is taken there; `codemap-contract` is free)
- [x] Python adapter (`ast`), in `codemap-adapters`; `codemap init` picks it
- [ ] Elixir (`mix xref`), Java and .NET adapters
- [ ] GitHub Action: checks + before/after Mermaid PR comment
