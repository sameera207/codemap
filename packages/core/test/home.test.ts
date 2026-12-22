import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findRepoRoot } from "../src/config.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const saved = process.env.CODEMAP_HOME;
let home: string;
beforeEach(() => {
  // A home folder with Codemap installed in it, a repo without a map and one with.
  home = realpathSync(mkdtempSync(join(tmpdir(), "codemap-userhome-")));
  for (const d of [".codemap/bin", "work/plain/src", "work/mapped/.codemap", "work/mapped/src"]) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, "work/mapped/.codemap/config.yaml"), "codemap: 1\n");
  process.env.CODEMAP_HOME = join(home, ".codemap");
});
afterEach(() => {
  if (saved === undefined) delete process.env.CODEMAP_HOME;
  else process.env.CODEMAP_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

it("~/.codemap (Codemap's install) doesn't make the home folder a repo", () => {
  expect(findRepoRoot(join(home, "work/plain/src"))).toBeUndefined();
  expect(findRepoRoot(home)).toBeUndefined();
  expect(findRepoRoot(join(home, "work/mapped/src"))).toBe(join(home, "work/mapped"));
});

it("won't set up a map in the home folder", () => {
  const r = spawnSync(process.execPath, [cli, "init", "--repo", home], { encoding: "utf8" });
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain("home folder");
  expect(existsSync(join(home, "docs"))).toBe(false);
  expect(existsSync(join(home, ".codemap/config.yaml"))).toBe(false);
});
