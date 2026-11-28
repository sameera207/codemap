# @codemap/core

Map model, file format, Mermaid renderer, adapter runner and checks (the deterministic
boundary checker), plus the `codemap` CLI. See the root README for the commands.

```ts
import { analyze } from "@codemap/core";
const a = await analyze(repoRoot, { files: ["src/a.ts"] });
a.findings; a.observed; a.filesByComponent; a.unmapped;
```
