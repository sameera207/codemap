---
description: Describe how a component's code is organised today, as nested components
argument-hint: "<component>"
allowed-tools: ["Bash", "Read", "Glob", "Grep", "Write", "Edit"]
---

Describe how the code inside the component `$ARGUMENTS` is organised **today**, as a proposal of
nested components for the user to approve. Use `codemap` if it is on PATH, otherwise
`~/.codemap/bin/codemap`. If no component was given, ask which one (`codemap brief --list`).

This maps what the code already is. It is not a redesign:

- **Never suggest moving, renaming or splitting files**, or a better structure. If the code is
  tangled, say so as a fact ("`a.ts` and `b.ts` depend on each other, so they can't be separated"),
  not as a fix.
- **Covers take files where they are now**, and only files this component owns today.
- **Lines come only from references the code already has.** Never add a line the code doesn't need,
  and never leave one out: the proposal must keep `codemap check` clean once it's written.
- **No ports.** Which files form a group's public interface is a design decision for the user. You
  may point out files that look like one (a hub, or the files other groups use), as a fact.
- **One level only.** Don't nest groups inside groups. Nesting stops one level below a component (D26):
  describe a component at the component level (top level, or right inside a container), never one that's
  already nested; `codemap brief --internal --grouping` refuses it.
- **No forced structure.** If the files don't fall into groups (everything references everything,
  or there are only a handful), say so and propose nothing, or only the groups that are clear.

Steps:

1. Read the component's brief (`codemap brief <component>`) and its structure
   (`codemap brief <component> --internal`): each file's references inside the component, hubs,
   reference loops, layers, entry points from other components, and tests. Read the files themselves
   only as far as you need to name and describe what each group does.
   A big component (over 60 code files) is shown **by folder** instead: each folder one level below
   the folder its files share, with its size, the references between folders (with counts), folder
   loops and layers, hub files and entry points. Work at that level: groups are whole folders. Go one
   level deeper (`--depth 2`) only for a folder that's clearly several concerns, and list files
   (`--depth files`) only to place the few that sit outside any folder.
2. Find the groups the code already has. Good evidence, strongest first: files that mostly reference
   each other and little else; a layer of foundation files the rest build on; a folder that already
   holds one concern; a set of files only one entry point uses. Keep files in a reference loop
   together. Entry points used by other components (often an `index` or CLI file), tests and
   non-code files (README, package.json) usually stay in the parent, which may use every group.
3. Write the groups to a scratch JSON file (outside the repo) as
   `[{ "id": "<name>", "label": "…", "description": "…", "covers": ["…"] }]`, with `id` one
   lowercase segment (it becomes `<component>/<name>`). Prefer folder globs (`src/billing/**`) over
   file lists wherever a group holds a whole folder: they keep the map short and keep taking new
   files as the folder grows. Then test them:
   `codemap brief <component> --internal --grouping <file>`. It lists the files each group takes,
   what stays in the parent, and the lines the code needs. Fix any overlap, empty cover or file
   outside the component and run it again until it says it writes cleanly (exit 0).
4. Show the user the proposal: each nested component with its label, one-line description and
   files; what stays in the parent; the lines between groups (with the reference count, so a line
   carried by one import stands out); and any facts worth knowing (two-way lines, hubs, files that fit
   nowhere). Also fill in a missing `description` on the component itself if the code makes it clear
   (add it to the JSON file as `{ "description": "…", "groups": [...] }`).
   Then load the same proposal into the editor's Describe dialog, running in the background so you're
   woken when the engineer is done:
   `codemap open --describe <component> --grouping <file> --wait`. Tell the user they can review it in
   the editor (move files between groups, rename, then **Write** or **Dismiss proposal**) or reply in
   chat. If the editor isn't installed, carry on in chat only.
5. Then, whichever comes first:
   - **The wait reports it was written** (it prints the nested components and lines the engineer wrote,
     which may differ from your proposal): run `codemap check` and report the result, noting anything
     the engineer changed.
   - **Dismissed**, or the editor was closed: nothing was written. Ask whether to change the proposal.
   - **The user answers in chat**: apply their changes to the JSON file and re-run step 3. Once they
     approve, write it with `codemap brief <component> --internal --grouping <file> --write` (it writes one
     `module` per group with exactly the lines step 3 listed, fills in the description, re-renders, and
     clears the proposal waiting in the editor). Then run `codemap check` and report.
   - **The wait stopped first** (long waits can time out) and the user types "continue": run
     `codemap brief <component>` to see what was written, then `codemap check`.

   Never write the component files by hand, and leave the parent's own frontmatter as it is (except a
   description the user approved). If check reports an error the new map caused, the proposal was wrong:
   fix it, don't leave it.
