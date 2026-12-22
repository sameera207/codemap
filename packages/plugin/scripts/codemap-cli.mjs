// Shared by the plugin's hooks: find the Codemap repo and CLI, and run it.
// Dependency-free on purpose: hooks run from the plugin cache, with no node_modules.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

export function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

/** The repo at or above `start`. ~/.codemap is Codemap's own install, not a map of the home folder. */
export function findRoot(start) {
  const installs = [join(homedir(), ".codemap"), ...(process.env.CODEMAP_HOME ? [resolve(process.env.CODEMAP_HOME)] : [])];
  let dir = resolve(start);
  for (;;) {
    const state = join(dir, ".codemap");
    if (existsSync(state) && !installs.includes(state)) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** The pinned CLI first (see `pnpm install:local`), so a broken workspace build can't break the hook. */
export function findCli(root) {
  const candidates = [
    process.env.CODEMAP_BIN,
    join(process.env.CODEMAP_HOME ?? join(homedir(), ".codemap"), "bin", "codemap"),
    join(root, "node_modules", ".bin", "codemap"),
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "codemap")),
  ];
  return candidates.find((c) => c && existsSync(c));
}

/** Whether `.codemap/config.yaml` has workflow steps (`workflow:` or `presets:`), without parsing YAML. */
export function hasWorkflow(root) {
  try {
    return /^(workflow|presets)\s*:/m.test(readFileSync(join(root, ".codemap", "config.yaml"), "utf8"));
  } catch {
    return false;
  }
}

export function codemap(cli, root, args, input) {
  const r = spawnSync(cli, [...args, "--repo", root], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...(input !== undefined ? { input } : {}) });
  return { code: r.status ?? 2, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
