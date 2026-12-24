---
description: Set up Codemap in this repo and propose an initial map
allowed-tools: ["Bash", "Read", "Glob", "Grep", "Write", "Edit"]
---

Set up Codemap in this repo:

1. Run `codemap init` (or `~/.codemap/bin/codemap init`). It creates `.codemap/config.yaml`,
   adds `.codemap/pending/` to `.gitignore`, and renders `docs/arch/system.md`. Then run
   `codemap adapters install`: it downloads the language adapters listed in the config, which the checks and
   observed references need. If one can't be installed, tell the user why.
2. Look at the repo's top-level structure and propose 3–8 components: an ID, a label, a one-line `description`, a `kind`,
   `covers` globs, and the lines between them. Base the lines on the references the code
   actually has (`codemap map` lists observed references once components exist).
   If the user describes modules that don't exist yet, propose them as planned components
   (`status: planned` with a `goal` brief and the `covers` where the code will go); they're built
   later with `/codemap:build <id>`.
3. Show the proposal to the user and wait for approval. Then write one
   `docs/arch/<id>/<id>.md` per component (frontmatter with `codemap: 1`), run `codemap render` and
   `codemap check`, and report the result.
