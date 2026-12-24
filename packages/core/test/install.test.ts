import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installAdapters, resolveAdapter } from "../src/index.js";

let tmp: string;
let index: Record<string, Record<string, { url: string; sha256: string; contract: number }>>;

/** Release a fake adapter the way codemap-adapters does: an npm-shaped tarball and an entry in the index. */
function release(name: string, version: string, entry: string, contract = 1): void {
  const file = join(tmp, "stage", "package", entry);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `#!/bin/sh\necho ${name} ${version}\n`);
  chmodSync(file, 0o755);
  const url = `${name}-${version}.tgz`;
  execFileSync("tar", ["-czf", join(tmp, url), "-C", join(tmp, "stage"), "package"]);
  rmSync(join(tmp, "stage"), { recursive: true });
  const sha256 = createHash("sha256").update(readFileSync(join(tmp, url))).digest("hex");
  index[name] = { ...index[name], [version]: { url, sha256, contract } };
  writeFileSync(join(tmp, "index.json"), JSON.stringify({ adapters: index }));
}
const cached = () => readdirSync(join(tmp, "home/adapters")).sort();

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "codemap-install-"));
  index = {};
  vi.stubEnv("CODEMAP_HOME", join(tmp, "home"));
  vi.stubEnv("CODEMAP_ADAPTERS_INDEX", join(tmp, "index.json"));
  release("node", "0.1.0", "adapter.mjs");
  release("node", "0.1.2", "adapter.mjs");
  release("node", "0.2.0", "adapter.mjs");
  release("ruby", "0.1.0", "bin/codemap-adapter-ruby");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

describe("codemap adapters install", () => {
  it("installs the newest version each range allows, where core finds it", async () => {
    const refs = [{ name: "node", range: "^0.1" }, { name: "ruby" }];
    expect(refs.map((r) => resolveAdapter(tmp, r)?.source)).not.toContain("cache");
    expect(await installAdapters(refs)).toMatchObject([
      { name: "node", version: "0.1.2", status: "installed" },
      { name: "ruby", version: "0.1.0", status: "installed" },
    ]);
    expect(cached()).toEqual(["node@0.1.2", "ruby@0.1.0"]);
    expect(resolveAdapter(tmp, refs[0])).toMatchObject({ source: "cache", command: [process.execPath, join(tmp, "home/adapters/node@0.1.2/adapter.mjs")] });
    const ruby = resolveAdapter(tmp, refs[1])!;
    expect(execFileSync(ruby.command[0], { encoding: "utf8" }).trim()).toBe("ruby 0.1.0");
  });

  it("leaves an installed version alone, and upgrades beside it when a newer one is released", async () => {
    const ref = { name: "node", range: "^0.1" };
    await installAdapters([ref]);
    expect(await installAdapters([ref])).toMatchObject([{ status: "present", version: "0.1.2" }]);
    release("node", "0.1.3", "adapter.mjs");
    expect(await installAdapters([ref])).toMatchObject([{ status: "installed", version: "0.1.3" }]);
    expect(cached()).toEqual(["node@0.1.2", "node@0.1.3"]);
  });

  it("refuses a download that doesn't match its checksum, and leaves nothing behind", async () => {
    index.node["0.2.0"].sha256 = "0".repeat(64);
    release("ruby", "0.1.1", "bin/codemap-adapter-ruby");
    const [node, ruby] = await installAdapters([{ name: "node" }, { name: "ruby" }]);
    expect(node).toMatchObject({ status: "failed", detail: expect.stringContaining("checksum") });
    expect(ruby).toMatchObject({ status: "installed" });
    expect(cached()).toEqual(["ruby@0.1.1"]);
  });

  it("repairs a folder with no adapter in it", async () => {
    mkdirSync(join(tmp, "home/adapters/ruby@0.1.0/lib"), { recursive: true });
    expect(await installAdapters([{ name: "ruby" }])).toMatchObject([{ status: "installed" }]);
    expect(existsSync(join(tmp, "home/adapters/ruby@0.1.0/bin/codemap-adapter-ruby"))).toBe(true);
  });

  it("says why nothing can be installed", async () => {
    release("java", "0.1.0", "adapter.mjs", 2);
    const results = await installAdapters([{ name: "cobol" }, { name: "node", range: "^3" }, { name: "java" }]);
    expect(results.map((r) => r.status)).toEqual(["failed", "failed", "failed"]);
    expect(results[0].detail).toContain("available: java, node, ruby");
    expect(results[1].detail).toContain("no released version matches ^3");
    expect(results[2].detail).toContain("codemap update");
  });

  it("fails clearly when the index can't be read", async () => {
    writeFileSync(join(tmp, "index.json"), "<html>");
    await expect(installAdapters([{ name: "node" }])).rejects.toThrow("is not an adapter index");
  });
});
