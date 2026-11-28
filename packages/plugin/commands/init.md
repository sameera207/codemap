---
description: Set up Codemap in this repo and propose an initial chart
allowed-tools: ["Bash", "Read", "Glob", "Grep", "Write", "Edit"]
---

Set up Codemap in this repo:

1. Run `codemap init` (or `~/.codemap/bin/codemap init`). It creates `.codemap/config.yaml`,
   adds `.codemap/pending/` to `.gitignore`, and renders `docs/arch/system.md`.
2. Look at the repo's top-level structure and propose 3–8 boxes: an ID, a label, a one-line `description`, a `kind`,
   `covers` globs, and the rhumb lines between them. Base the lines on the references the code
   actually has (`codemap chart` lists observed references once boxes exist).
   If the user describes modules that don't exist yet, propose them as planned boxes
   (`status: planned` with a `goal` brief and the `covers` where the code will go); they're built
   later with `/codemap:build <id>`.
3. Show the proposal to the user and wait for approval. Then write one
   `docs/arch/<id>/<id>.md` per box (frontmatter with `codemap: 1`), run `codemap render` and
   `codemap check`, and report the result.
