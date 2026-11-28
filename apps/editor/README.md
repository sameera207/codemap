# @codemap/editor

Electron editor. It shows a repo's map, file ownership, ports and checks, and updates live
as files change. It can create, move and delete boxes and edit their label, description and covers; everything
else (lines, ports, kinds) is still edited in the map files.

- Canvas (React Flow, dagre auto-layout): nested boxes as groups, ports as handles (inbound on
  the left, outbound on the right). Lines are solid when present in code, dashed when
  declared but not in code, and red dashed for undeclared references; thickness scales with the
  reference count. Positions come from `.codemap/layout.json` when present.
- Sidebar: box tree with file counts, and the Unmapped bucket.
- Inspector: Files (covers with live match counts, lines, owned files), Ports
  (operations and types), Health (findings), plus each line's references (file:line).
- New box (top bar, sidebar `+`, double-click the canvas, or from an unmapped file): name, ID
  (folder path, derived from the name), parent, kind, description and covers. Covers come from a
  typed glob or path, a file/folder picker, a drop from Finder, or unmapped suggestions; a live
  preview shows what the box would own, which files move in from the box it's nested in (the
  deepest box wins, so that's not an overlap), and which would overlap a sibling box. When all the
  overlaps are with one box, one click nests the new box inside it instead.
- Delete a box (Delete in the inspector, or Delete/Backspace on a selected box): removes its
  map folder and other boxes' lines to it after a confirmation that lists both. Source files
  are never touched; they become unmapped. A box with nested boxes must be emptied first.
- Planned boxes: tick **Planned** and write a **Goal** when creating (or editing) a box. They're
  drawn dashed with a "planned" badge. **Build with Codemap** copies `/codemap:build <id>`;
  **Copy brief** copies `codemap brief <id>` (goal, location, ports it can use, rules) to hand
  to an epic planner or any other skill.
- Planned connections: drag from one box's edge handle to another's (drop on a port handle to go
  through that port) when at least one of them is planned, and say what the connection means. It
  is saved as `{ to, via?, note }` in the using box's `lines`, drawn purple and dotted, and handed
  to whoever builds the box. Lines between built boxes can't be drawn: they come from the code.
  Click a line to edit its note, or to remove a planned connection.
- Codebases: the sidebar's **Codebases** section lists the repos boxes can live in. **+** adds one: a
  name, an ID, its git URL (saved in `system.md`) and where it's checked out on this machine (saved
  in the gitignored `.codemap/local.yaml`). Pick a codebase when creating or editing a top-level box.
  Nested boxes always use their parent's. Boxes in another repo get a coloured badge, show "other
  repo" instead of a file count, and are left out of checks. Lines to them are drawn by hand with a
  note, and shown teal and dash-dotted.
- Move a box inside another (the Edit form's "Inside" picker, or drag it onto a box in the sidebar;
  drop on "Boxes" for the top level). Its folder moves to match the hierarchy, and every use of
  its ID follows: its and its nested boxes' `id`, other boxes' lines, `adapter`/`owner`/queue
  fields, its ports' `box`, and saved layout positions.
- Edit a box's label and description (Edit, or double-click it) and its covers (Files tab).
  Writes go through `@codemap/core` (`createBox`, `updateBox`, `deleteBox`, `moveBox`), which keep the frontmatter's
  formatting and re-render the Mermaid.

```sh
pnpm build
codemap open                               # or:
pnpm start -- --repo /path/to/repo          # from apps/editor
```

Without `--repo`, it asks for a folder. `CODEMAP_SCREENSHOT=out.png` writes a capture after the
first check run and quits (a dev aid).
