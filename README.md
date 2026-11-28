# Portolan

**Chart your codebase. Mark where the dragons are.**

Portolan is a visual editor for architecture diagrams that live next to your code and drive it. Draw a box, map it to the files it covers, connect boxes with rhumb lines, and mark the interfaces that must not change. Edit the chart and Claude Code updates the code to match. Change the code and soundings tell you whether you've crossed a boundary.

## Vocabulary

| Term | Meaning |
|---|---|
| **Chart** | A Mermaid diagram (C4 component view) saved as markdown in the repo |
| **Box** | A region of code mapped to files or globs |
| **Port** | A defined interface (hexagonal port) with in/out parameters |
| **Rhumb line** | A dependency or call between boxes |
| **Soundings** | The deterministic checker for cross-boundary changes |
| **Drift / Shoal** | Non-breaking / breaking interface change |
| **Uncharted** | Files not covered by any box (terra incognita) |
| **Here be dragons** | Areas flagged as risky or not yet understood |
| **Pilot** | A language adapter (Ruby, Elixir, Python, Node) |
| **Rutter** | The Claude Code skill that keeps chart and code in sync |

## Layout

```
packages/core       chart model, file format, soundings
packages/contract   pilot schema + conformance suite
packages/plugin     Claude Code plugin (rutter skill, hooks, MCP)
apps/editor         Electron editor
adapters/node       reference Node pilot (moves out once the contract is proven)
fixtures/           sample repos for end-to-end tests
docs/arch/          Portolan's own chart
```

Other pilots live in their own repos: `portolan-pilot-ruby`, `portolan-pilot-elixir`, `portolan-pilot-python`.

## Docs

- [SPEC.md](docs/SPEC.md): what to build (file formats, soundings, pilots, editor)
- [DECISIONS.md](docs/DECISIONS.md): why, and what was rejected
- [ROADMAP.md](docs/ROADMAP.md): build order and milestones
- [Guide: repo layout](docs/guides/repo-layout.md): where charts and mappings are saved in your repo

## Development

```sh
pnpm install
pnpm build
```
