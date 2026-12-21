import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchMap, readFetched } from "../src/fetch.js";
import { assembleWorkspace, createWorkspace, fetchWorkspace, saveWorkspaceRepo } from "../src/workspace.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A "remote": a bare repo holding the fixture's code and map, on branch `trunk`. Returns its file:// URL. */
export function makeRemote(tmp: string, name: string, extra?: (work: string) => void): { url: string; work: string } {
  const work = join(tmp, `${name}-work`);
  cpSync(fixture, work, { recursive: true });
  git(work, "init", "-q", "-b", "trunk");
  git(work, "config", "user.email", "t@example.com");
  git(work, "config", "user.name", "T");
  extra?.(work);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "init");
  const bare = join(tmp, `${name}.git`);
  git(tmp, "clone", "-q", "--bare", work, bare);
  return { url: `file://${bare}`, work };
}

describe("fetching maps", () => {
  let tmp: string;
  const saved = process.env.CODEMAP_HOME;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "codemap-fetch-"));
    process.env.CODEMAP_HOME = join(tmp, "home");
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODEMAP_HOME;
    else process.env.CODEMAP_HOME = saved;
    rmSync(tmp, { recursive: true, force: true });
  });

  it("fetches only the map files from the default branch, and refreshes them", () => {
    const { url, work } = makeRemote(tmp, "billing", (w) => writeFileSync(join(w, "CODEOWNERS"), "docs/arch/ @acme/billing\n"));
    const f = fetchMap(url);
    expect(f).toMatchObject({ url, branch: "trunk" });
    expect(existsSync(join(f.dir, ".codemap/config.yaml"))).toBe(true);
    expect(existsSync(join(f.dir, "docs/arch/system.md"))).toBe(true);
    expect(existsSync(join(f.dir, "CODEOWNERS"))).toBe(true);
    expect(existsSync(join(f.dir, "package.json"))).toBe(false);
    expect(existsSync(join(f.dir, "src"))).toBe(false);
    expect(readFetched(url)).toEqual(f);

    writeFileSync(join(work, "docs/arch/new.md"), "---\nlabel: New\n---\n");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "more");
    git(work, "push", "-q", join(tmp, "billing.git"), "trunk");
    const again = fetchMap(url);
    expect(again.commit).not.toBe(f.commit);
    expect(existsSync(join(again.dir, "docs/arch/new.md"))).toBe(true);
  });

  it("says why a repo can't be fetched, and leaves no cache behind", () => {
    expect(() => fetchMap(`file://${join(tmp, "missing.git")}`)).toThrow(/couldn't fetch the map of/);
    expect(readFetched(`file://${join(tmp, "missing.git")}`)).toBeUndefined();
  });

  it("shows a remote-only repo from its fetched map, labelled with the branch", () => {
    const { url } = makeRemote(tmp, "billing");
    const ws = join(tmp, "ws");
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing", repo: url });
    saveWorkspaceRepo(ws, { id: "gone", name: "Gone", repo: `file://${join(tmp, "nope.git")}` });
    expect(assembleWorkspace(ws).repos[0].status).toBe("remote-only");

    const r = fetchWorkspace(ws);
    expect(r.fetched).toEqual(["billing"]);
    expect(Object.keys(r.failed)).toEqual(["gone"]);
    const [billing] = assembleWorkspace(ws).repos;
    expect(billing).toMatchObject({ status: "fetched", version: { source: "remote", branch: "trunk", label: "remote · trunk" } });
    expect(billing.loaded!.map.components.length).toBeGreaterThan(0);
  });
});
