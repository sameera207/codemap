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

export function findRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, ".codemap"))) return dir;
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

export function codemap(cli, root, args) {
  const r = spawnSync(cli, [...args, "--repo", root], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 2, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
