import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** `~/.codemap`, or `$CODEMAP_HOME` when set (tests, portable installs). Workspaces and fetched maps live here. */
export function codemapHome(): string {
  return process.env.CODEMAP_HOME ? resolve(process.env.CODEMAP_HOME) : join(homedir(), ".codemap");
}

/** Whether `dir` is where Codemap is installed: named like a repo's `.codemap/`, but it holds no map. */
export function isCodemapHome(dir: string): boolean {
  const abs = resolve(dir);
  return abs === codemapHome() || abs === join(homedir(), ".codemap");
}
