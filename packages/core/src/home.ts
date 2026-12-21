import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** `~/.codemap`, or `$CODEMAP_HOME` when set (tests, portable installs). Workspaces and fetched maps live here. */
export function codemapHome(): string {
  return process.env.CODEMAP_HOME ? resolve(process.env.CODEMAP_HOME) : join(homedir(), ".codemap");
}
