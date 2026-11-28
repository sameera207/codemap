---
portolan: 1
boxes:
  editor: { covers: ["apps/editor/**"] }
  plugin: { covers: ["packages/plugin/**"] }
  core: { covers: ["packages/core/**"] }
  contract: { covers: ["packages/contract/**"], kind: port }
  pilots: { covers: ["adapters/**"] }
---

# Portolan, charted by Portolan

```mermaid
flowchart LR
  editor[Editor] --> core[Core]
  plugin[Plugin / Rutter] --> core
  core --> contract{{Contract port}}
  pilots[Pilots] --> contract
```
