# @portolan/pilot-node

Reference Node/TypeScript pilot, built on the TypeScript compiler API. It lives here until the
contract is proven, then moves out.

```sh
portolan-pilot-node describe
portolan-pilot-node edges --root <dir> [--files <f...>]
portolan-pilot-node signatures --root <dir> --file <f> --symbol <name>
```

- Imports, `export … from`, `import type`, dynamic `import()`, `require()` and `import("x").T`
  each become an edge with a line number.
- Resolves through each package's tsconfig. Workspace packages (`@scope/pkg`) map back from
  `dist/` to their source files, even when they aren't declared dependencies.
- Node builtins and third-party packages become `kind: package` edges.
