---
name: architecture
description: Keep code inside the boundaries of a Codemap architecture map. Use in any repo with a `.codemap/` directory, before changing code that crosses modules, when Codemap checks report a violation, and whenever editing `docs/arch/**` (components, ports, lines).
---

# Architecture: working inside the Codemap map

This repo has an architecture map that lives in `docs/arch/` (or `map_root` in
`.codemap/config.yaml`). The map is the agreed design. Your job is to implement work
**inside** it, and to make map changes visible to the user rather than slipping them in.

## The map in one minute

- **Component**: a region of code. `docs/arch/<id>/<name>.md`; the folder path is the component ID
  (`orders/fulfilment`). Its YAML frontmatter is the source of truth:
  `kind`, `covers` (globs, single files, `!negations`), `ports`, `lines`, `dragons`.
- **Port**: a typed interface owned by a component, one YAML file under `<component>/ports/`.
- **Line**: a declared dependency, `lines: [{ to: payments, via: ChargeCustomer }]`.
  Code in component A may reference code in component B **only** if A declares a line to B.
  `library` components may be used by anyone; `external` components may only be imported by their `adapter`.
- **Nesting** stops one level below a component: a component may have nested components, and those may
  not have their own (containers aren't a level). A nested component links to anything outside its parent
  **through the parent**: propose `orders → payments`, not `orders/fulfilment → payments/refunds` (a line
  covers what's nested in its ends; checks warn about the leaf-to-leaf line).
- **Unmapped**: a file no component covers. A warning, not an error. Nested components own their files
  before their parent does.
- **Container** (`container: true` on a top-level module): a big area of the system (C4 level 2), carved
  inside a codebase; a codebase without any is one container. Its components nest inside it. A reference
  between two containers is reported as "Admin reaches into Billing" before the component detail.
  `codemap brief <container>` gives a container's components and the lines in and out of it.
- **Here be dragons** (`dragons: true`): risky, not yet understood. Move carefully, and ask
  before restructuring.
- **Planned component** (`status: planned` + `goal`): agreed in the map but not built yet. The `goal`
  is the brief (what it does, what it offers, what it uses); `covers` says where its code will
  go, and may match nothing yet. `/codemap:build <id>` builds one.
- **Goal** (`goals: [{ id, text }]` on any component): an agreed change to that component that isn't
  built yet, referenced as `<component>#<goal>`. Goals are for changes to the architecture (a new port,
  line, nested component, or where code goes), not every task. `/codemap:build <component>#<goal>`
  builds one; a goal is removed from `goals:` once built (git keeps the record).
- **Change** (`<mapRoot>/changes/<id>.md`): a design spanning components, agreed before it's
  built. The file holds the design as free-form markdown (problem, decisions, out of scope, open
  questions, and anything another workflow produced, such as a requirements interview); its generated
  block shows the change's diagram and goals. Its **goals** are the open goals and planned components
  tagged `change: <id>`, with their planned lines; each lists the change's other goals it needs. A change
  records architecture only: how the work is sliced and ordered is the planner's job (an epic planner,
  a spec tool, or the user), not Codemap's. Its `source:` links the spec, epic or proposal it came from;
  its `notes:` hold what you found while planning (`context`, `question`) and your review of the design
  (`review`), shown to the engineer in the editor. `codemap brief --change <id>` is the whole design,
  self-contained (`--format json` for scripts); `codemap change new|set|note|done|list` manages them.
  A change is deleted once its last goal is built (`codemap change done <id>`).
- **Planned connection**: a line to or from a planned component, drawn while planning, with a
  `note` saying what it means (`{ to: billing, note: "Orders asks Billing to invoice a paid
  order" }`). Briefs show it as "(planned)". It's part of the plan: build it as the note says.
  A line between built components can be planned for an open goal of the component it starts from
  (`{ to: payments, goal: refunds, note: "…" }`); briefs show it as "(planned for goal …)", and it's
  built with that goal.
- **Connection to remove**: a line that works today, marked `remove: <goal>` with an open goal of the
  component it starts from (`{ to: payments, via: ChargeCustomer, remove: queue-charges }`). It stays,
  and stays checked, until the goal is built; briefs list it under "Connections it removes". Building the
  goal takes out every reference along it (the goal says what replaces it), and `codemap mark-built`
  deletes the line, refusing while any reference is left.
- **Codebase** (declared in `system.md` with its git URL): another repo of the system. Each repo owns
  its own map; the system view is put together from them. A line to a component in another repo names
  it `<codebase>:<id>` (`{ to: "billing:payments", via: ChargeCustomer }`); it's an HTTP call, a queue
  and the like, checked against that repo's port, and `.codemap/ports.lock` records the port's version
  this repo was built against. An older map may still keep a codebase's components here as labels
  (`codebase: <id>` on a top-level component): checks here skip them, and `codemap move-to-repo <id>`
  moves them into that repo's own map once it has one. Never create another repo's code in this one.
- **Workspace**: a folder outside any repo that lists the repos shown together (`workspace.yaml`), where
  each is checked out, and whose each is (`mine`). It holds no components, except a **planned repo**'s
  (one with no repo yet). `codemap workspace status` shows them; the version shown is the local checkout,
  else the remote's default branch.

## Commands

Use `codemap` if it is on PATH, otherwise `~/.codemap/bin/codemap`.

| Command | Use it to |
|---|---|
| `codemap which <file>` | Find which component owns a file before you add a reference to it |
| `codemap check` | Run checks for the whole repo (exit 1 on errors) |
| `codemap check --changed` | Run checks for your uncommitted changes |
| `codemap render` | Regenerate the Mermaid blocks after any edit to `docs/arch/**` |
| `codemap map` | Dump the full map, ownership and observed references as JSON |
| `codemap brief [component]` | Markdown for planning: a map of every component, or one component's goal, location, ports, dependencies and rules |
| `codemap brief <component> --internal` | How a component's files reference each other today (hubs, loops, layers, entry points, tests); `--grouping <file>` tests proposed nested components and lists the lines they need, `--write` writes them (`/codemap:describe`) |
| `codemap change note <id> add --kind context\|question\|review --text "…" [--about a,b]` | Leave a note on a change for the engineer to see in the editor |
| `codemap brief --change <id> --format doc` | The change as a plan's Architecture section: a link to the live design, its diagram and an impact table (new, reshaped, used), stamped with the commit. Paste it into the plan; the `plan-architecture` check tells when it's out of date |
| `codemap mark-built <component>` / `<component>#<goal>` | Mark a planned component or an open goal built once its files pass checks (closes the change after its last goal) |
| `codemap workflow` / `codemap workflow try --skill <name>` | The repo's workflow steps: when Codemap tells you what, and what it checks; `try` shows what a step would say |
| `codemap workspace status` / `codemap workspace fetch` | The repos in this repo's workspace: checked out, fetched or planned, and whose; fetch the maps of the ones not checked out |
| `codemap approve <codebase>:<Port> [--fetch]` | Record another repo's port as it is now, after this repo is adapted to its change (or once a planned link's port exists) |
| `codemap change link <id> <codebase> [--pr <url>] [--first]` | Record another repo a change spans, its PR, and whether its part goes first |
| `codemap open --change <id> [--wait]` | Open the editor on a change (or bring an open editor to it); `--wait` runs until the engineer clicks Done or closes it, then prints what changed |

You get the architecture by area, not all at once. A session starts with just an index of the
components. When a prompt names a component or points at a file or folder, that component's brief is added (once
per session). When you find the work involves another area (from a plan, a ticket or the code
you're reading), load that area yourself with `codemap brief <component>` before changing it; use
`codemap brief --file <path>` to find a file's component. Load the whole map (`codemap brief`) only
when the work spans most of the map. Before you finish, any file you changed that no component covers
is handed back to you: move it into the component it belongs to, or propose a component or `covers` change. Checks also run automatically: after every Edit/Write on the edited file, and on your
uncommitted changes before you finish. When they report errors, fix them before moving on.

## Rules

1. **Never edit generated content.** Anything between `<!-- codemap:generated:start -->` and
   `<!-- codemap:generated:end -->` is written by `codemap render`. Edit the frontmatter
   instead, then run `codemap render`.
2. **Never make checks pass by changing the map.** Don't add a line, add a port,
   widen `covers`, or set `dragons: true` to silence a violation. Instead, either:
   - **refactor** so the reference goes through an existing line and the target's port
     (move the code, inject the dependency, call the port instead of the internals), or
   - **propose** the map change: show the user the exact frontmatter diff and why it's
     needed, and wait for approval before applying it.
3. **The user can change the map.** When they ask for a new component, line or port, edit the
   frontmatter as asked, then run `codemap render` and `codemap check`.
   A new top-level area of the system is a **container decision**: ask the engineer before creating
   one, and never set `container: true` without their approval.
4. **Check before you cross a boundary.** Before importing from another area of the code,
   run `codemap which <target file>`. If it's in another component with no line from yours, follow rule 2.
5. **New files.** Put them inside the component they belong to, so the existing `covers` globs own
   them. If a new file ends up unmapped, tell the user and suggest which component should cover it.
6. **Report honestly.** When you finish, say whether checks are clear. If you proposed a
   map change, list it.
7. **Plan with the brief, whatever skill is planning.** Before planning or building work in a component
   (an epic, a feature, a refactor), whether through `/codemap:build`, an epic planner or any
   other skill, make sure you have that component's brief (from the prompt or `codemap brief <component>`)
   and use it: put the code under its covers, depend only
   on what it lists (or propose new lines and ports), and follow its rules. Plans and tickets you
   write should name the component, where the code goes and the lines/ports involved.
8. **Planned components are built on request.** Don't put code into a planned component unless the user
   asked you to build it (usually via `/codemap:build`). When you build one:
   - write its code only inside its `covers`;
   - build each planned connection to or from it as its `note` says: those lines are already
     approved, so write the code on both sides (adding a port where the note implies one);
   - propose any other line and port it needs (in it and in the components that will use it),
     derived from the goal and the code you'll write, and wait for approval;
   - mark it built with `codemap mark-built <component>` once your changes add no check errors and
     the component owns files (it refuses otherwise).
   If other work needs a planned component that isn't built yet (e.g. Orders should call Billing),
   say so and suggest building it, rather than putting that code somewhere else.
9. **Open goals are built on request, then removed.** If a request matches an open goal, build it as
   that goal (`codemap brief <component>#<goal>` for its brief). Its planned connections are approved:
   build each as its note says. Propose any other lines and ports it needs and wait for approval, as for
   a planned component. Once your changes add no check errors, run `codemap mark-built <component>#<goal>`: it removes the
   goal, and its lines stay as ordinary lines (one beside a line that already works merges into it; if it
   asks, let the user choose `--fold-notes` or `--keep-notes`). Lines the goal removes are deleted, once no
   code references them: `mark-built` lists any reference left; remove those in the code, not with `--force`. Don't add goals for ordinary tasks; suggest one only when
   agreed work would change the architecture and won't be built right away.
10. **Check the architecture impact while planning.** Whenever a plan, epic, spec or proposal is taking
   shape (in chat, an epic planner, OpenSpec or any other tool), before anyone slices it into tasks:
   list the components it touches, load their briefs, and sort each into one bucket:
   - **inside**: behaviour changes within its boundaries. No map change.
   - **reshaped**: a new or changed port, a new line, a `covers` change or a nested component. A goal.
   - **new**: something no component does today. A planned component.
   Also note code that would land where no component covers it. If everything is *inside*, say so in one
   line and carry on. Otherwise, once per piece of work, tell the user what you found as **facts and
   questions only**: which components it touches and how, constraints from the map (locked ports and
   who uses them, dragons, lines that don't exist yet), and what the spec leaves open. **Don't propose a
   design**: no new components, goals or lines of your own. The engineer should think it through
   unprompted. Then offer:
   1. **Design it in the editor** (recommended): you'll review it when they're done;
   2. **Draft it for me**: you propose a design for them to adjust;
   3. **Skip**: carry on planning with briefs only.
   A breaking change to a port other components use is the exception to skipping: it shouldn't be sliced
   until a change records it. You can't know for sure a port change is breaking until its file is
   edited; say "likely breaking" and why.
11. **The engineer designs; you prepare and review.** When they choose to design:
   - Create the change with the spec as its body and a link back to it:
     `codemap change new <id> --title "…" --body-file <spec> --source <url or path>`.
   - Record what you found as notes, so they see it beside the canvas:
     `codemap change note <id> add --kind context --text "…" --about <component>` for each fact or
     constraint, `--kind question` for each open question. Notes state facts; they never suggest a shape.
   - Run `codemap open --change <id> --wait` **in the background** (Bash with `run_in_background`), and
     tell them: design it in the editor, then click **Done, back to Claude** or close the editor; **if I
     don't pick it up after that (long waits can time out), type "continue" here.** End your turn there.
     You're woken when the command finishes; its output says what they changed. If it can't open the
     editor (no editor, a remote or cloud session), say so and let them design in chat instead: they
     describe it, you write it to the map.
   - **If the wait stops without a summary** (it was killed or timed out: no "Design of change …" in its
     output), tell them the editor is still theirs: finish, click Done, and type "continue". When they
     say "continue" or "done" in chat and no wait has reported, run `codemap change summary <id>`: it
     prints the same summary from the snapshot taken when the wait started. Then review as below.
   - **Review.** Read `codemap brief --change <id>` (their edits are already in the files), including
     answers to the questions. Review the design against **the spec** (does every requirement have a
     home? are the answers reflected?) and **the map** (connections that skip a port, breaking changes to
     shared ports, cycles, a library depending on a module, code planned inside a dragon). If the wait
     said nothing changed, ask whether they're finished before reviewing.
   - **If there are findings:** replace the last review with this one
     (`codemap change note <id> clear --kind review`, then one `--kind review` note per finding, with
     `--about`), give a short summary, and run `codemap open --change <id> --wait` in the background
     again: the editor comes back on the change with the Review section filled in. Don't fix the design
     yourself unless they ask. Repeat until a review finds nothing they want to change.
   - **When it's settled:** clear the review notes, say the design is settled, and **go back to the
     workflow that was running** (the epic planner's slicing step, OpenSpec's `tasks.md`, or the plan
     in chat), giving it `codemap brief --change <id>` as the architecture to slice against.
   - **Drafting** (option 2, or when asked): write the planned components with `change: <id>`, goals
     with `change: <id>` on existing components, and the lines each needs. Where there's a real choice,
     describe two options and let them pick, rather than presenting one as settled.
   Keep the design in the change file and the structure in the goals; don't repeat one in the other.
   Run `codemap render` after map edits. Don't slice the work or set a build order: once the design is
   settled, hand `codemap brief --change <id>` (`--format json` for a tool) to whatever plans the work,
   and build the goals each of its slices names. If the plan is a document (an epic plan, a spec's
   `plan.md`), put `codemap brief --change <id> --format doc` in it as its Architecture section, so the
   plan points at the live design and carries a snapshot of it.
12. **Follow the repo's workflow steps.** A repo can name the points in its own workflow where Codemap
   speaks (`workflow:` in `.codemap/config.yaml`; `codemap workflow` lists them). A message that starts
   "Codemap, workflow step `<name>`" comes from one: do what it says at that point of the workflow, and
   fix what its checks report. A step that blocks (a command denied, a stop held back) stays blocked
   until its check passes: fix the cause, don't work around the gate.

13. **Work across repos one repo at a time.** When work spans repos (a change's "Other repos", a line to
   `<codebase>:<id>`, a goal on another repo's component):
   - Each repo's map and code change together, in that repo, on its own branch: run `codemap brief` there.
     Never write another repo's map or code from this one.
   - The repo that provides a port goes first (`--first` on the change's repo); the repo that calls it
     builds against the new port and then runs `codemap approve <codebase>:<Port>`.
   - **Whose repo is it?** `codemap workspace status` says (`mine` / another team's). If it isn't
     recorded, ask the user once and record it: `codemap workspace mine <id> yes|no`
     (`codemap workspace owners <id>` suggests an answer from CODEOWNERS).
   - **Another team's repo:** ask the user each time, suggesting a **goal hand-off** (a goal on their
     component, in their map, describing what this side needs) over changing their code. Do what they say.
   - **Pull requests only when the user asks**, one per repo, each linking the others; record each with
     `codemap change link <id> <codebase> --pr <url>`.
   - A planned repo (no repo yet) can't be built: `codemap brief` refuses its components. Ask the user to
     link one first (Settings → Repos, or `codemap workspace link <id> --path <dir>`).

## When checks fail

| Check | What it means | What to do |
|---|---|---|
| `boundary` | A references B with no A → B line | Refactor through a declared line, or propose the line |
| `library` | A library component depends on a module | Move the shared code into the library, or invert the dependency |
| `external` | A provider SDK imported outside its adapter component | Call the adapter component's port instead |
| `overlap` | Two components cover the same file | Propose narrowing one component's `covers` |
| `mermaid` | Generated Mermaid is out of date | Run `codemap render` |
| `map` / `parse` | The map itself is invalid | Fix the frontmatter or port file you just edited |
| `unmapped` | No component covers a file (warning) | Suggest an owning component to the user |
| `stale-cover` | A `covers` glob matches nothing (warning) | Mention it; the component may need updating |
| `cross-repo` | Another repo's port changed, moved or is gone since this repo recorded it (an error for a breaking change when `strict`) | Adapt this repo's code to it, then `codemap approve <codebase>:<Port>`; if it can't be adapted here, tell the user and suggest a goal for the other repo's owners |
