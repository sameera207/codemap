# @portolan/editor

Electron editor, read-only for v1. It shows a repo's chart, file ownership, ports and soundings,
and updates live as files change.

- Canvas (React Flow, dagre auto-layout): nested boxes as groups, ports as handles (inbound on
  the left, outbound on the right). Rhumb lines are solid when present in code, dashed when
  declared but not in code, and red dashed for undeclared references; thickness scales with the
  reference count. Positions come from `.portolan/layout.json` when present.
- Sidebar: box tree with file counts, and the Uncharted bucket.
- Inspector: Files (covers with live match counts, rhumb lines, owned files), Ports
  (operations and types), Health (findings), plus each line's references (file:line).

```sh
pnpm build
portolan open                               # or:
pnpm start -- --repo /path/to/repo          # from apps/editor
```

Without `--repo`, it asks for a folder. `PORTOLAN_SCREENSHOT=out.png` writes a capture after the
first soundings run and quits (a dev aid).
