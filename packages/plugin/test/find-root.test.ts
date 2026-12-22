import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { findRoot } from "../scripts/codemap-cli.mjs";

const saved = process.env.CODEMAP_HOME;
let home: string;
afterEach(() => {
  if (saved === undefined) delete process.env.CODEMAP_HOME;
  else process.env.CODEMAP_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

it("hooks don't take the home folder for a repo because Codemap is installed in ~/.codemap", () => {
  home = mkdtempSync(join(tmpdir(), "codemap-userhome-"));
  for (const d of [".codemap/bin", "work/plain", "work/mapped/.codemap", "work/mapped/src"]) mkdirSync(join(home, d), { recursive: true });
  process.env.CODEMAP_HOME = join(home, ".codemap");
  expect(findRoot(join(home, "work/plain"))).toBeUndefined();
  expect(findRoot(join(home, "work/mapped/src"))).toBe(join(home, "work/mapped"));
});
