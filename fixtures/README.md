Sample repos for end-to-end tests.

- `node-sample/`: a small TypeScript app with known violations: an undeclared line, a
  library depending on a component, a provider SDK imported outside its adapter, an overlap,
  an unmapped file and a stale cover. The core, adapter and plugin tests run against it.
