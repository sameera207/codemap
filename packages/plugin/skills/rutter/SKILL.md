---
name: rutter
description: Keep code inside a Codemap chart's boundaries. Use in any repo with a `.codemap/` directory, before changing code that crosses modules, when Codemap soundings report a violation, and whenever editing `docs/arch/**` (boxes, ports, rhumb lines).
---

# Rutter: sailing by the Codemap chart

This repo has an architecture chart that lives in `docs/arch/` (or `chart_root` in
`.codemap/config.yaml`). The chart is the agreed design. Your job is to implement work
**inside** it, and to make chart changes visible to the user rather than slipping them in.

## The chart in one minute

- **Box**: a region of code. `docs/arch/<id>/<name>.md`; the folder path is the box ID
  (`orders/fulfilment`). Its YAML frontmatter is the source of truth:
  `kind`, `covers` (globs, single files, `!negations`), `ports`, `lines`, `dragons`.
- **Port**: a typed interface owned by a box, one YAML file under `<box>/ports/`.
- **Rhumb line**: a declared dependency, `lines: [{ to: payments, via: ChargeCustomer }]`.
  Code in box A may reference code in box B **only** if A declares a line to B.
  `library` boxes may be used by anyone; `external` boxes may only be imported by their `adapter`.
- **Uncharted**: a file no box covers. A warning, not an error. Nested boxes own their files
  before their parent does.
- **Here be dragons** (`dragons: true`): risky, not yet understood. Move carefully, and ask
  before restructuring.
- **Planned box** (`status: planned` + `goal`): agreed in the chart but not built yet. The `goal`
  is the brief (what it does, what it offers, what it uses); `covers` says where its code will
  go, and may match nothing yet. `/codemap:build <id>` builds one.
- **Planned connection**: a rhumb line to or from a planned box, drawn while planning, with a
  `note` saying what it means (`{ to: billing, note: "Orders asks Billing to invoice a paid
  order" }`). Briefs show it as "(planned)". It's part of the plan: build it as the note says.

## Commands

Use `codemap` if it is on PATH, otherwise `~/.codemap/bin/codemap`.

| Command | Use it to |
|---|---|
| `codemap which <file>` | Find which box owns a file before you add a reference to it |
| `codemap check` | Run soundings for the whole repo (exit 1 on errors) |
| `codemap check --changed` | Run soundings for your uncommitted changes |
| `codemap render` | Regenerate the Mermaid blocks after any edit to `docs/arch/**` |
| `codemap chart` | Dump the full chart, ownership and observed references as JSON |
| `codemap brief [box]` | Markdown for planning: a map of every box, or one box's goal, location, ports, dependencies and rules |

You get the architecture by area, not all at once. A session starts with just an index of the
boxes. When a prompt names a box or points at a file or folder, that box's brief is added (once
per session). When you find the work involves another area (from a plan, a ticket or the code
you're reading), load that area yourself with `codemap brief <box>` before changing it; use
`codemap brief --file <path>` to find a file's box. Load the whole map (`codemap brief`) only
when the work spans most of the chart. Before you finish, any file you changed that no box covers
is handed back to you: move it into the box it belongs to, or propose a box or `covers` change. Soundings also run automatically: after every Edit/Write on the edited file, and on your
uncommitted changes before you finish. When they report errors, fix them before moving on.

## Rules

1. **Never edit generated content.** Anything between `<!-- codemap:generated:start -->` and
   `<!-- codemap:generated:end -->` is written by `codemap render`. Edit the frontmatter
   instead, then run `codemap render`.
2. **Never make soundings pass by changing the chart.** Don't add a rhumb line, add a port,
   widen `covers`, or set `dragons: true` to silence a violation. Instead, either:
   - **refactor** so the reference goes through an existing rhumb line and the target's port
     (move the code, inject the dependency, call the port instead of the internals), or
   - **propose** the chart change: show the user the exact frontmatter diff and why it's
     needed, and wait for approval before applying it.
3. **The user can change the chart.** When they ask for a new box, line or port, edit the
   frontmatter as asked, then run `codemap render` and `codemap check`.
4. **Check before you cross a boundary.** Before importing from another area of the code,
   run `codemap which <target file>`. If it's in another box with no line from yours, follow rule 2.
5. **New files.** Put them inside the box they belong to, so the existing `covers` globs own
   them. If a new file ends up uncharted, tell the user and suggest which box should cover it.
6. **Report honestly.** When you finish, say whether soundings are clear. If you proposed a
   chart change, list it.
7. **Plan with the brief, whatever skill is planning.** Before planning or building work in a box
   (an epic, a feature, a refactor), whether through `/codemap:build`, an epic planner or any
   other skill, make sure you have that box's brief (from the prompt or `codemap brief <box>`)
   and use it: put the code under its covers, depend only
   on what it lists (or propose new lines and ports), and follow its rules. Plans and tickets you
   write should name the box, where the code goes and the lines/ports involved.
8. **Planned boxes are built on request.** Don't put code into a planned box unless the user
   asked you to build it (usually via `/codemap:build`). When you build one:
   - write its code only inside its `covers`;
   - build each planned connection to or from it as its `note` says: those lines are already
     approved, so write the code on both sides (adding a port where the note implies one);
   - propose any other rhumb line and port it needs (in it and in the boxes that will use it),
     derived from the goal and the code you'll write, and wait for approval;
   - remove `status: planned` only once your changes add no soundings errors and the box owns
     files.
   If other work needs a planned box that isn't built yet (e.g. Orders should call Billing),
   say so and suggest building it, rather than putting that code somewhere else.

## When soundings fail

| Check | What it means | What to do |
|---|---|---|
| `boundary` | A references B with no A → B rhumb line | Refactor through a declared line, or propose the line |
| `library` | A library box depends on a component | Move the shared code into the library, or invert the dependency |
| `external` | A provider SDK imported outside its adapter box | Call the adapter box's port instead |
| `overlap` | Two boxes cover the same file | Propose narrowing one box's `covers` |
| `mermaid` | Generated Mermaid is out of date | Run `codemap render` |
| `chart` / `parse` | The chart itself is invalid | Fix the frontmatter or port file you just edited |
| `uncharted` | No box covers a file (warning) | Suggest an owning box to the user |
| `stale-cover` | A `covers` glob matches nothing (warning) | Mention it; the box may need updating |
