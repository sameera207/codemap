# Codemap — Design Decisions

Short ADR-style log. Each entry: decision, why, and what was rejected.

---

### D1. Diagram edits are intent; the agent writes the code
**Decision:** A map change becomes a reviewable plan that Claude Code implements. No
deterministic code generation beyond port interface files.
**Why:** A Mermaid diff ("added an arrow A → B") does not specify a code change. An agent can
bridge intent to implementation; templates can't.
**Rejected:** Template-based code generation from diagrams.

### D2. Frontmatter is the source of truth; Mermaid is always generated
**Decision:** Each map `.md` has YAML frontmatter (components, covers, ports, lines) and a generated
Mermaid block between `codemap:generated` markers.
**Why:** Mermaid only models nodes/edges/labels. Embedding globs and port schemas in `%%`
comments is fragile and unrendered. Generating Mermaid keeps GitHub's visual always accurate.
**Rejected:** Mermaid as source with comment-encoded mappings; two independently editable sources.

### D3. Mermaid must regenerate on every change, enforced by CI
**Decision:** Editor regenerates on save; architecture runs `codemap render`; checks fail if the
committed Mermaid ≠ regenerated.
**Why:** The GitHub-rendered diagram is how most people will see the architecture.

### D4. A folder hierarchy of map files, not one file
**Decision:** `docs/arch/<component>/<component>.md`, nested folders for nested components, one port per file.
Component ID = folder path.
**Why:** Scales to large repos; small PR diffs; fewer merge conflicts; maps naturally to C4
drill-down; GitHub browsable at every level.
**Rejected:** Single `arch.yaml`.

### D5. Layout positions live outside the map
**Decision:** `.codemap/layout.json` holds x/y.
**Why:** Moving a component isn't an architecture change and shouldn't show up as one in review.

### D6. C4 component view only in v1 *(superseded by D24)*
**Decision:** No sequence diagrams in v1.
**Why:** Boundaries and interfaces are the value; sequences add scope without enforcing anything.

### D7. Components own files via globs and single files; one owner per file
**Decision:** `covers` accepts globs, negations and explicit files. Overlap is an error;
uncovered files are "unmapped" warnings. New files inside a component's globs are fine.
**Why:** Existing codebases (especially Rails, layered by type) need domains that cut across
folders. Unmapped files make gaps visible without blocking adoption.

### D8. Ports are first-class, typed, and attached to components
**Decision:** Ports render as handles on component borders (inbound left, outbound right). Lines
connect port → port. Ports have language-neutral typed inputs/outputs/errors.
**Why:** The goal is to design interfaces, not internals; hexagonal architecture becomes concrete.
**Note:** The current scaffold in `packages/core/src/index.ts` models `Port` as a `Component` kind.
Per this decision, ports should become a separate entity owned by a component, and `Component.kind` should
become the component kinds in D10. Update the types when starting M1.

### D9. Port contracts are generated code + locked
**Decision:** Port interfaces are generated per language (TS interface, Python Protocol, Elixir
behaviour, Ruby module + optional RBS) and marked do-not-edit. `ports.lock` records version +
hash; `codemap approve` is the only way to change it.
**Why:** Fully deterministic: regenerate-and-diff detects tampering in every language. Contract
changes become explicit in PRs.

### D10. Component kinds decide which check run
**Decision:** `module`, `http_api`, `database`, `queue`, `external`, `library`, `job`.
Kinds are plugins (schema + adapter commands + rules).
**Why:** "Only Payments touches the `charges` table" and "only the Stripe adapter imports the
SDK" are where real coupling hides in a monolith. Generic import checks miss them.

### D11. Breaking vs non-breaking changes, semver bump
**Decision:** Every port change is classified (see SPEC §7.3). Non-breaking → minor, breaking → major.
Both still require `approve`, but the review UI separates them and allows "keep non-breaking changes only".
**Why:** Reviewers need to see blast radius; safe changes shouldn't be blocked behind breaking ones.

### D12. Two enforcement layers: deterministic checks + architecture skill
**Decision:** Checks (no AI) run in hooks, pre-commit and CI. The architecture skill governs agent
behaviour and must never make checks pass by editing the map; it refactors or proposes.
**Why:** Same verdict for humans, agents and CI. The approval gate keeps the map meaningful.

### D13. Adapters are executables speaking JSON, written in their own language
**Decision:** Adapter = CLI with `describe`, `edges`, `signatures`, `routes`, `tables`, `messages`
commands, JSON over stdout, validated against `@codemap/contract`.
**Why:** Ruby is best parsed with Prism, Elixir with `mix xref`, Python with `ast`. Each
community can contribute in its own stack. Core stays language-agnostic.
**Rejected:** All parsing in TypeScript (tree-sitter only). May still be used as a fallback.

### D14. Ruby is in v1, and the monolith is the flagship use case
**Decision:** Ruby adapter ships in v1 alongside Node, Python, Elixir. Observe → baseline → ratchet
is the headline workflow.
**Why:** The real target codebases are a Ruby monolith with no Packwerk and Elixir services.
**Approach:** Constant-reference extraction via Prism + Zeitwerk naming; Rails association
handling; optional precise mode via generated temporary Packwerk config.

### D15. Adapters are selected per repo, cached globally
**Decision:** `.codemap/config.yaml` pins adapters; `codemap init` auto-detects from
`Gemfile`, `mix.exs`, `package.json`, `pyproject.toml`. Installed into `~/.codemap/adapters/`.
**Why:** One developer works across Ruby, Elixir, Python and Node repos; polyglot repos need
several adapters at once.

### D16. Monorepo for core + plugin + editor + contract; every adapter in one shared repo
**Decision:** This repo (pnpm + Turborepo + Changesets) holds `core`, `contract`, `plugin` and `editor`. Every
adapter (Node, Ruby, then Python, Elixir, …) lives in one shared repo,
[`codemap-adapters`](https://github.com/sameera207/codemap-adapters), each released on its own. They aren't on this
repo's map. Codemap's installer includes none of them: `codemap adapters install` downloads the ones a repo lists,
from that repo's releases, found through its `index.json` and checked against the checksum there.
**Why:** Plugin and editor must ship as one unit with the core they were built against;
atomic format changes. Adapters bring their language's toolchain, which has no place in this repo's build and tests,
and nobody should get adapters for languages they don't use.
**Mitigation:** Explicit contract version, also in the index, so an adapter that needs a newer Codemap isn't
installed. Each Codemap release includes the contract package, whose conformance suite runs in the adapters repo's CI.
**This repo's own tests and checks** use the released Node adapter, a dev dependency pinned in the root `package.json`.
**Rejected (2026-12-24):** A repo per language, as first decided. Adapters are thin (D30), too small to each
carry their own CI, releases and issues, and a contract change can be made and tested across all of them in one
pull request. The cost is a CI that needs every language installed. Anyone can still publish an adapter from
their own repo: the contract is all it needs. Also rejected: keeping Node here and shipping it with Codemap, since
it would be the one adapter built, released and installed differently.

### D17. Core in TypeScript
**Decision:** `@codemap/core` is TypeScript, shared by the Electron editor and the plugin.
**Why:** No duplicated logic between editor and CLI; Node is present wherever Claude Code is.

### D18. Editor follows the draftflow pattern
**Decision:** Electron app launched via `/codemap open` (bound to the session) or standalone.
Handoff via file bridge `.codemap/pending/plan.json`. Watches files for live updates.
**Why:** Proven pattern; the editor never needs to call Claude directly.

### D19. Codemap records a change's architecture; the planner slices it
**Decision:** A change lists its goals (new components and goals on existing components) and what each
needs from the others. It doesn't group them into slices or set a build order. `codemap brief --change`
(markdown or JSON) is what the team's planner reads, and `/codemap:build` builds whatever goals one of
the planner's slices names.
**Why:** Teams already have a planner that decides slicing, such as an epic-planning skill writing to
Confluence, or OpenSpec. Two tools deciding the order would conflict, and slicing depends on things
Codemap can't see (team capacity, release plans, feature flags, review size). Codemap's job is to give
the planner the architecture: what exists, what's changing, what depends on what, and to keep the code
inside the boundaries while it's built.
**Rejected:** Slices as Codemap's own build plan, ordered so what's used is built first, with
`/codemap:build <change>` building them all. That made Codemap a second planner.

### D20. The engineer designs a change; Claude prepares and reviews
**Decision:** When planning finds work that reshapes or adds components, Claude gives the engineer
facts and questions (as `context` and `question` notes on a new change), not a design, and opens the
editor on it (`codemap open --change <id>`). The engineer designs; Claude reviews the design against the
spec and the map and leaves `review` notes. Notes show in the editor beside the canvas. Claude drafts a
design only when asked, and then offers options where there's a real choice.
**Why:** A design Claude drew first anchors the engineer: they review its shape instead of thinking it
through, and a finished-looking diagram invites approval. The design step exists to make the engineer
think. Claude is most useful, and least biasing, preparing the facts and reviewing for gaps and rule
breaks.
**Rejected:** Claude drafting by default and opening the editor on the draft.
**Handing back:** Claude runs `codemap open --change <id> --wait` in the background, so it's woken when
the engineer clicks Done or closes the editor, and reopens the editor for each review round. Typing
"done" in chat still works; nothing depends on remembering to. Long waits can be timed out by Claude
Code, so a stopped wait loses nothing: the starting snapshot stays in `.codemap/pending/waiting.json`,
the editor tells the engineer to click Done and type "continue", and `codemap change summary` reports
the round.

### D21. Claude describes a component's structure; it doesn't redesign it
**Decision:** `/codemap:describe <component>` proposes nested components for the structure the code
already has: covers take files where they are, lines are exactly the references between the groups
(computed by `codemap brief <component> --internal --grouping`, so writing it keeps `codemap check`
clean), no ports, one level per run. If the code is tangled it says so as a fact; it never suggests
moving files or a better structure.
**Why:** A component's inside is where Claude spends most of its time, and a flat component says little
about it. Describing what's there is mapping, like `init`, not design, so D20's anchoring concern
doesn't apply. Lines computed from the code (not guessed) make accepting a proposal safe.
**Rejected:** Recommending a reorganisation (better groups, files to move). That's design, which D20
leaves to the engineer; it can still be done through a change.
**In the editor:** a component's **Describe structure…** opens a dialog with the same facts. The engineer
puts files into groups (a whole folder becomes `folder/**`), and the lines are computed live with
`tryGrouping` and checked again from fresh references just before writing, so they can't be chosen by hand.
`/codemap:describe` hands its proposal over through D18's file bridge (`.codemap/pending/describe.json`,
via `codemap open --describe <c> --grouping <file> --wait`). The engineer adjusts it, then writes or
dismisses it, and the editor's answer (`described.json`) wakes the waiting session, as D20's Done does.
Approving in chat writes the same way (`brief --internal --grouping <file> --write`) and clears the proposal.
**At scale:** mapping a big codebase goes coarse to fine: a few broad components first, then Describe on
each, one level at a time. So Describe works at the folder level. The dialog is a folder tree that starts
collapsed past 40 files; picking a group for a folder gives it everything inside (written as `folder/**`),
and opening a folder is only for exceptions. Each folder row shows its size and its references to the rows
beside it, rolled up from its files. Past 60 code files `brief --internal` rolls up into folders too
(`--depth <n|files>` to change it), so Claude proposes folder globs from a brief that stays short.

### D22. Workflows name their own steps; Codemap's vocabulary inside them is fixed
**Decision:** Codemap's objective is three jobs: show the architecture as it is, let the engineer build
it visually (planned components, goals, connections), and keep Claude's code inside it. Process (slicing,
stories, PRs, review rounds) belongs to whichever workflow drives the work: Codemap's own
(`/codemap:build`) or the team's (an epic planner, Spec Kit). A repo connects its workflow with named
steps in `.codemap/config.yaml`: each step says when it runs (`skill`, `file`, `command`, `prompt`,
`stop`), what Claude is told (`text`, briefs) and what Codemap checks (`changed`, `plan-architecture`,
`task-components`), and whether a failure blocks or warns. Presets are pre-written steps
(`presets: [speckit]`). The plugin runs the steps from hooks: Codemap watches the workflow from outside
("tell and check"), so the workflow's skills don't have to know about Codemap.
**Why:** Fixed roles (`planners:`, `implementers:`) assume every workflow has those roles; Spec Kit
already doesn't (is `/speckit.tasks` a planner?). Step names belong to the workflow, while the events and
actions are what Codemap can actually observe and do, so they stay a small, fixed vocabulary that can be
documented and validated (`codemap workflow` lists the steps, `codemap workflow try` previews one).
**Rejected:** Steps running commands of their own (`check: [{ run: … }]`): the config is committed and
the hooks run on every developer's machine, so anyone who can commit could make sessions run commands.
Built-in checks only, for now. Also rejected: steps that depend on each other. Each step stands alone,
and every step an event matches runs, in the order written.
**Contract:** Codemap's own skills use only the commands in `docs/CONTRACT.md` (briefs, checks,
`mark-built`), versioned like the adapter contract. "Mark built" became a command for this reason: a
story implementer couldn't close a goal without knowing the map's file format.

### D23. A plan carries a pointer to the architecture and a snapshot of it
**Decision:** `codemap brief --change <id> --format doc` prints a plan's Architecture section: a link to
the live change file, the change's diagram, and an impact table (each component new, reshaped or used
unchanged), with a marker holding the change's digest and the commit. The `plan-architecture` check
finds the section and compares the digest with the change now, so a plan whose design moved on is
reported as stale. Once the change is built and closed, the section stays as a record.
**Why:** Plans live outside the repo's map (Confluence, a spec folder, a PR), and people read them
without Codemap. A link alone goes stale silently or breaks; a copy alone drifts. Both, with a digest,
reads on its own and can be checked.

### D24. Two C4 levels: containers and components; code opens in the editor
**Decision:** The map has a container level (L2) above components (L3). A container is a whole codebase,
or a virtual container: a top-level module with `container: true`, a boundary carved inside a monolith.
The editor shows one level at a time and drills between them; L2 lines are the L3 lines rolled up. Below
L3 there is no diagram: code opens in the engineer's own editor. `system.md` renders L2, and each
container's file its L3. Supersedes D6.
**Why:** A large monolith has too many components for one canvas, and its engineers already think in a
few big areas. Virtual containers let those areas be named and checked without splitting the repo, and
adopted gradually (the rest stays Ungrouped). A container is a component with one flag, so checks, briefs
and nesting need no new rules. A code-level diagram would duplicate what the editor already shows better.

### D25. Containers expand in place on one canvas
**Decision:** The editor's system canvas is the main view at every level. A container opens where it sits,
with its components inside it, and closes again; several can be open at once, and lines run between the
components on screen, or to the container card when it's closed. A container's own view stays, as **Focus**,
for a container too big to work on beside the rest. Everything starts closed; a focus request (Claude's
change, `--select`) opens what it points at. Positions inside an open container are the ones its own view
keeps in `layout.json`, so the file's format is unchanged. Refines D24's "one level at a time" for the
editor; the Mermaid in `system.md` and each container's file still renders one level each.
**Why:** Drilling into a container hid the rest of the system, and getting to a sibling container meant
going up and back down. Lines to other containers ended on ghosts instead of the components they reach. On
one canvas you never lose your place, and a line between two containers can be followed end to end.

### D26. One nested level; nested components link through their parents
**Decision:** A component may have nested components, and those may not have their own: a component nested
two levels deep is a `nesting` error, and creating, moving or describing one is refused. Containers aren't a
level (in `commerce/payments/refunds`, with `commerce` a container, `refunds` is the one nested level). A
line from a nested component to anything outside its parent is a `nesting` warning naming the line between
the parents to draw instead; a boundary error names that line too. In the editor, a box opened in place that
can't be read whole offers **Focus**.
**Why:** Big components do have structure worth checking, but each level deeper makes the map more like the
folder tree: more to keep up to date, less that the code doesn't already say. Below one nested level, the
structure is code. Lines between parents keep a component's inside its own business: what's nested in it
can be reorganised without touching lines elsewhere, and a line already covers what's nested in its ends.
**Rejected:** Unlimited depth with a hint when a level only mirrors folders (still invites the folder tree);
making leaf-to-leaf lines an error (blocks adoption of maps that already have them).

### D27. A goal can plan work on a line that already works
**Decision:** A line's identity is its ends, its port and its goal. What works today is a line with no goal;
what's to build is a line with one, and both can join the same two components. The canvas draws one line per
pair and port: solid when it works, dotted when it's only planned, and solid with a `+N goals` chip when goals
plan more on a line that works. A built goal's line merges into the line that works; its note is folded in
only if the engineer says so.
**Why:** Two components often need to talk for a second reason after the first is built. Refusing a second
line hid that work; replacing the line lost how it works today. Notes say what to build until the goal is
built, then what the line does, so folding one in is a judgement the engineer makes.
**Rejected:** Two parallel lines on the canvas (noise on busy maps); always appending the note (a note about
what to build rarely reads well as what the line does); dropping it silently.
**Now / Planned:** the canvas can draw only what works today (Now) or that plus the plan (Planned), a view
choice that never changes the map. In Now, a goal's line that code already exercises is kept: Now shows the
system as it runs, not as the map has marked it built.

### D28. Removing a line that works is a goal
**Decision:** A line the code makes can't be deleted from the map directly: it's marked `remove: <goal>` with
an open goal of the component it starts from, and deleted when that goal is built, once no code references
the other end. Planning the removal shows how the line works today (its note and the references behind it)
and asks for the goal's text, starting from the line's note, which has to be rewritten as the change.
**Why:** Deleting the line alone turns every reference behind it into a violation with nothing saying what
should replace it. The code is the work; a goal says what it is and lets Claude build it. Starting from the
note puts what the line does in front of the engineer while they write what changes.
**Rejected:** Deleting the line and letting checks flag the code (no record of intent); a separate kind of
"removal goal" (a goal can add and remove lines at once, e.g. moving a call from one component to another);
deleting the line on `mark-built` regardless of the code (the map would claim what the code doesn't do).

### D29. Each repo owns its map; a workspace only shows them together
**Decision:** A system spanning repos has one map per repo, in that repo. The system view is put together
from them by a **workspace** (a folder outside any repo: which repos, where they're checked out, whose),
showing each repo's local checkout, else its remote's default branch (only the map files are fetched).
Lines between repos name `<codebase>:<id>` and hang on the other repo's port; the caller records the port's
version in `ports.lock` (`uses:`) and is warned when it changes (an error for a breaking change when
`strict`). A change spanning repos is built one repo at a time, the provider first, with pull requests
only when asked; for another team's repo Claude asks each time, suggesting a goal hand-off. A repo that
doesn't exist yet can be planned in the workspace, and must be linked before it's built.
**Why:** A shared repo is used by several teams; with one map in it, edited through PRs like its code, there
is no second copy to drift. Ports are the contract between teams, so the caller records what it was built
against and sees what changed. Opening the app shouldn't need a repo: the workspace is the app's own folder.
**Rejected:** One hub map listing every repo's components (nobody in those repos sees or checks it, and two
teams' hubs disagree); copying other repos' maps into a workspace (a second copy drifts); a central
registry of callers (a CI step may collect them later); opening PRs automatically.
See [specs/multi-repo.md](specs/multi-repo.md).

### D30. Adapters wrap existing tools; Codemap does the judging
**Decision:** An adapter runs a dependency tool its language already has and converts the output to the
contract's `edges`. The tool reads the code; core alone compares it with the map. The tool isn't bundled: it's a
dependency the user installs in their project. We write our own extraction only where no tool fits. An adapter runs the
tool with its own settings, not the team's, and says clearly when the tool is missing or too old. The contract allows for what such tools
can't give: `line` is optional, and an adapter that reads compiled code says `needsBuild`, so core leaves it
out of checks made straight after an edit.
**Why:** A parser and import resolver per language is more than we can maintain, and the tools' authors already
keep up with their languages. Judging in core keeps one set of rules (boundaries, containers, nesting, kinds)
for every language, and gives the canvas every reference, not only the violations. In the project, the team
controls the tool's version and CI gets the same one.
**Tried (2026-12-24):** import-linter's engine, `grimp`, gives every import with its line. dependency-cruiser
found the same file references as the Node adapter, but has no line numbers and leaves workspace packages pointing at
`dist/`. ArchUnit needs compiled classes and misses references to inlined constants, which `jdeps` sees.
Packwerk needs a Rails app that boots, and only sees references between packages, which are folders. NetArchTest names
the failing types and nothing else.
**Rejected:** Generating each tool's rules from the map and importing its violations. The map would need translating
into every tool's rule language, several can't express covers that cut across folders, and violations alone
can't draw what the code does. Also rejected: using a team's own config for the tool, whose excludes would
silently hide references.
**So:** Node stays on the TypeScript compiler API, already an existing tool. Ruby keeps its Prism-based extraction,
as Packwerk doesn't fit.
**Python uses `ast`, not `grimp`** (changed while building it, 2026-12-24). `grimp` fails for the whole project when one file
has a syntax error, which is normal mid-edit, and skips folders without an `__init__.py` inside a package (39 of
Flask's 175 internal imports). `ast` is the parser in Python's standard library, so there's still no parser to
maintain, only the step from module names to files, and nothing for the user to install. It finds every import
`grimp` does in Django, Flask, SQLAlchemy and Celery.

---

## Open questions
- **Port surface strictness:** once A → B exists, may A import *any* file in B, or only files
  mapped to B's ports? (Spec assumes port files only; consider a `surface: open` escape hatch for
  observe mode.)
- **Ruby dynamic dispatch:** how loudly to flag `send`/`constantize` that can't be resolved.
- **Auto-approve non-breaking changes?** Config flag to let them skip manual approval.
- **Editor framework:** React Flow vs custom canvas (React Flow assumed).
