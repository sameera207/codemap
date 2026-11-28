// Shared by the plugin's hooks: find the Portolan repo and CLI, and run it.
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

export function findRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, ".portolan"))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** The pinned CLI first (see `pnpm install:local`), so a broken workspace build can't break the hook. */
export function findCli(root) {
  const candidates = [
    process.env.PORTOLAN_BIN,
    join(process.env.PORTOLAN_HOME ?? join(homedir(), ".portolan"), "bin", "portolan"),
    join(root, "node_modules", ".bin", "portolan"),
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "portolan")),
  ];
  return candidates.find((c) => c && existsSync(c));
}

export function portolan(cli, root, args) {
  const r = spawnSync(cli, [...args, "--repo", root], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 2, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
