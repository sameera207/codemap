import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** Run `codemap init` in a fresh folder holding `files`; returns the adapters it pinned. */
function init(files: string[]): string[] {
  root = mkdtempSync(join(tmpdir(), "codemap-init-"));
  for (const f of files) writeFileSync(join(root, f), "");
  // init writes the config first; with no map yet (no docs/arch/system.md) it then stops at rendering.
  spawnSync(process.execPath, [cli, "init", "--repo", root], { encoding: "utf8" });
  return loadConfig(root).adapters.map((a) => `${a.name}@${a.range}`);
}

describe("codemap init picks adapters from the repo's languages", () => {
  it("node for package.json, ruby for a Gemfile, both for both", () => {
    expect(init(["package.json"])).toEqual(["node@^0.1"]);
    expect(init(["Gemfile"])).toEqual(["ruby@^0.1"]);
    expect(init(["package.json", "Gemfile"])).toEqual(["node@^0.1", "ruby@^0.1"]);
  });

  it.each(["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile"])("python for a %s", (file) => {
    expect(init([file])).toEqual(["python@^0.1"]);
  });

  it("none for neither", () => {
    expect(init([])).toEqual([]);
    expect(readFileSync(join(root!, ".codemap/config.yaml"), "utf8")).toContain("adapters:\n  []");
  });
});
