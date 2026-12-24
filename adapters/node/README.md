# @codemap/adapter-node

Reference Node/TypeScript adapter, built on the TypeScript compiler API. It ships with Codemap; other
languages' adapters live in the shared `codemap-adapters` repo (D16).

```sh
codemap-adapter-node describe
codemap-adapter-node edges --root <dir> [--files <f...>]
codemap-adapter-node signatures --root <dir> --file <f> --symbol <name>
```

- Imports, `export … from`, `import type`, dynamic `import()`, `require()` and `import("x").T`
  each become an edge with a line number.
- Resolves through each package's tsconfig. Workspace packages (`@scope/pkg`) map back from
  `dist/` to their source files, even when they aren't declared dependencies.
- Node builtins and third-party packages become `kind: package` edges.
