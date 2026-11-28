---
description: Set up Portolan in this repo and propose an initial chart
allowed-tools: ["Bash", "Read", "Glob", "Grep", "Write", "Edit"]
---

Set up Portolan in this repo:

1. Run `portolan init` (or `~/.portolan/bin/portolan init`). It creates `.portolan/config.yaml`,
   adds `.portolan/pending/` to `.gitignore`, and renders `docs/arch/system.md`.
2. Look at the repo's top-level structure and propose 3–8 boxes: an ID, a label, a one-line `description`, a `kind`,
   `covers` globs, and the rhumb lines between them. Base the lines on the references the code
   actually has (`portolan chart` lists observed references once boxes exist).
   If the user describes modules that don't exist yet, propose them as planned boxes
   (`status: planned` with a `goal` brief and the `covers` where the code will go); they're built
   later with `/portolan:build <id>`.
3. Show the proposal to the user and wait for approval. Then write one
   `docs/arch/<id>/<id>.md` per box (frontmatter with `portolan: 1`), run `portolan render` and
   `portolan check`, and report the result.
