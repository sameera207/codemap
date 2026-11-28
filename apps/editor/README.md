# @codemap/editor

Electron editor. It shows a repo's map, file ownership, ports and checks, and updates live
as files change. It can create, move and delete components and edit their label, description and covers; everything
else (lines, ports, kinds) is still edited in the map files.

- Canvas (React Flow, dagre auto-layout): nested components as groups, ports as handles (inbound on
  the left, outbound on the right). Lines are solid when present in code, dashed when
  declared but not in code, and red dashed for undeclared references; thickness scales with the
  reference count. Positions come from `.codemap/layout.json` when present.
- Sidebar: component tree with file counts, and the Unmapped bucket.
- Inspector: Files (covers with live match counts, lines, owned files), Ports
  (operations and types), Health (findings), plus each line's references (file:line).
- New component (top bar, sidebar `+`, double-click the canvas, or from an unmapped file): name, ID
  (folder path, derived from the name), parent, kind, description and covers. Covers come from a
  typed glob or path, a file/folder picker, a drop from Finder, or unmapped suggestions; a live
  preview shows what the component would own, which files move in from the component it's nested in (the
  deepest component wins, so that's not an overlap), and which would overlap a sibling component. When all the
  overlaps are with one component, one click nests the new component inside it instead.
- Delete a component (Delete in the inspector, or Delete/Backspace on a selected component): removes its
  map folder and other components' lines to it after a confirmation that lists both. Source files
  are never touched; they become unmapped. A component with nested components must be emptied first.
- Planned components: tick **Planned** and write a **Goal** when creating (or editing) a component. They're
  drawn dashed with a "planned" badge. **Build with Codemap** copies `/codemap:build <id>`;
  **Copy brief** copies `codemap brief <id>` (goal, location, ports it can use, rules) to hand
  to an epic planner or any other skill.
- Planned connections: drag from one component's edge handle to another's (drop on a port handle to go
  through that port) when at least one of them is planned, and say what the connection means. It
  is saved as `{ to, via?, note }` in the using component's `lines`, drawn purple and dotted, and handed
  to whoever builds the component. Lines between built components can't be drawn: they come from the code.
  Click a line to edit its note, or to remove a planned connection.
- Codebases: the sidebar's **Codebases** section lists the repos components can live in. **+** adds one: a
  name, an ID, its git URL (saved in `system.md`) and where it's checked out on this machine (saved
  in the gitignored `.codemap/local.yaml`). Pick a codebase when creating or editing a top-level component.
  Nested components always use their parent's. Components in another repo get a coloured badge, show "other
  repo" instead of a file count, and are left out of checks. Lines to them are drawn by hand with a
  note, and shown teal and dash-dotted.
- Move a component inside another (the Edit form's "Inside" picker, or drag it onto a component in the sidebar;
  drop on "Components" for the top level). Its folder moves to match the hierarchy, and every use of
  its ID follows: its and its nested components' `id`, other components' lines, `adapter`/`owner`/queue
  fields, its ports' `component`, and saved layout positions.
- Edit a component's label and description (Edit, or double-click it) and its covers (Files tab).
  Writes go through `@codemap/core` (`createComponent`, `updateComponent`, `deleteComponent`, `moveComponent`), which keep the frontmatter's
  formatting and re-render the Mermaid.

```sh
pnpm build
codemap open                               # or:
pnpm start -- --repo /path/to/repo          # from apps/editor
```

Without `--repo`, it asks for a folder. `CODEMAP_SCREENSHOT=out.png` writes a capture after the
first check run and quits (a dev aid).
