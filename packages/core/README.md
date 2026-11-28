# @portolan/core

Chart model, file format, Mermaid renderer, pilot runner and soundings (the deterministic
boundary checker), plus the `portolan` CLI. See the root README for the commands.

```ts
import { analyze } from "@portolan/core";
const a = await analyze(repoRoot, { files: ["src/a.ts"] });
a.findings; a.observed; a.filesByBox; a.uncharted;
```
