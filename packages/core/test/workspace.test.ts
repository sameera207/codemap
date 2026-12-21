import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assembleWorkspace,
  createWorkspace,
  listWorkspaces,
  readWorkspace,
  removeWorkspaceRepo,
  saveWorkspaceRepo,
  unregisterWorkspace,
  workspacesForRepo,
  WORKSPACE_FILE,
} from "../src/workspace.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));

function gitRepo(dir: string, url?: string): string {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  if (url) execFileSync("git", ["remote", "add", "origin", url], { cwd: dir });
  return dir;
}

describe("workspaces", () => {
  let tmp: string;
  let ws: string;
  const saved = process.env.CODEMAP_HOME;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "codemap-workspace-"));
    process.env.CODEMAP_HOME = join(tmp, "home");
    ws = join(tmp, "shop-workspace");
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODEMAP_HOME;
    else process.env.CODEMAP_HOME = saved;
    rmSync(tmp, { recursive: true, force: true });
  });

  it("creates a workspace with no repos and lists it on this machine", () => {
    const w = createWorkspace(ws, "Shop");
    expect(w).toMatchObject({ name: "Shop", repos: [], findings: [] });
    expect(readFileSync(join(ws, WORKSPACE_FILE), "utf8")).toContain("codemap_workspace: 1");
    expect(listWorkspaces()).toEqual([{ path: ws, name: "Shop" }]);
    expect(() => createWorkspace(ws, "Shop")).toThrow(/already has/);
    unregisterWorkspace(ws);
    expect(listWorkspaces()).toEqual([]);
  });

  it("adds, updates and removes repos, keeping the file's comments", () => {
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "shop", name: "Shop monolith", repo: "git@github.com:acme/shop.git", path: "../shop", mine: true });
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing", repo: "https://gitlab.com/acme/billing.git" });
    saveWorkspaceRepo(ws, { id: "notifications", name: "Notifications", repo: "not-yet" });
    let w = readWorkspace(ws);
    expect(w.findings).toEqual([]);
    expect(w.repos).toEqual([
      { id: "shop", name: "Shop monolith", repo: "git@github.com:acme/shop.git", path: "../shop", mine: true, planned: false },
      { id: "billing", name: "Billing", repo: "https://gitlab.com/acme/billing.git", planned: false },
      { id: "notifications", name: "Notifications", planned: true },
    ]);
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing service", repo: "https://gitlab.com/acme/billing.git", mine: false });
    w = removeWorkspaceRepo(ws, "notifications");
    expect(w.repos.map((r) => [r.id, r.name, r.mine])).toEqual([
      ["shop", "Shop monolith", true],
      ["billing", "Billing service", false],
    ]);
    expect(readFileSync(join(ws, WORKSPACE_FILE), "utf8")).toMatch(/^# A Codemap workspace/);
    // Left out, an answer is kept; null forgets it.
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing service", repo: "https://gitlab.com/acme/billing.git" });
    expect(readWorkspace(ws).repos[1].mine).toBe(false);
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing service", repo: "https://gitlab.com/acme/billing.git", mine: null });
    expect(readWorkspace(ws).repos[1].mine).toBeUndefined();
  });

  it("refuses a second entry for the same repo, whatever form its URL takes", () => {
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing", repo: "git@github.com:acme/billing.git" });
    expect(() => saveWorkspaceRepo(ws, { id: "payments", name: "Payments", repo: "https://github.com/Acme/billing" })).toThrow(/billing is already this repo/);
    expect(() => saveWorkspaceRepo(ws, { id: "x", name: "X" })).toThrow(/git URL, a local path/);
    expect(() => saveWorkspaceRepo(ws, { id: "x", name: "X", repo: "not-yet", path: "../x" })).toThrow(/can't have a path/);
  });

  it("reports problems in a hand-edited file as findings", () => {
    mkdirSync(ws, { recursive: true });
    writeFileSync(
      join(ws, WORKSPACE_FILE),
      [
        "codemap_workspace: 1",
        "repos:",
        "  - id: a",
        "    repo: git@github.com:acme/a.git",
        "  - id: b",
        "    repo: https://github.com/acme/a",
        "  - id: a",
        "    path: ../a",
        "  - id: Bad",
        "  - id: c",
        "  - id: d",
        "    repo: not-yet",
        "    path: ../d",
      ].join("\n"),
    );
    const messages = readWorkspace(ws).findings.map((f) => f.message);
    expect(messages).toEqual([
      "repos a and b are the same repo (github.com/acme/a)",
      "repo a is listed twice",
      expect.stringContaining("needs an `id`"),
      "repo c needs a `repo` URL, a `path`, or `repo: not-yet`",
      "repo d is `repo: not-yet` but has a path; link the repo instead",
    ]);
    expect(readWorkspace(join(tmp, "nowhere")).findings[0].message).toMatch(/no workspace.yaml/);
  });

  it("assembles each repo's own map, with a status for the ones it can't load", () => {
    const shop = join(tmp, "code/shop");
    cpSync(fixture, shop, { recursive: true });
    gitRepo(shop, "git@github.com:acme/shop.git");
    gitRepo(join(tmp, "code/billing"), "git@github.com:acme/billing.git");
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "shop", name: "Shop", repo: "https://github.com/acme/shop", path: "../code/shop" });
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing", repo: "git@github.com:acme/other.git", path: join(tmp, "code/billing") });
    saveWorkspaceRepo(ws, { id: "gone", name: "Gone", path: "../code/gone" });
    saveWorkspaceRepo(ws, { id: "search", name: "Search", repo: "git@github.com:acme/search.git" });
    saveWorkspaceRepo(ws, { id: "notifications", name: "Notifications", repo: "not-yet" });

    const a = assembleWorkspace(ws);
    expect(a.repos.map((r) => [r.id, r.status])).toEqual([
      ["shop", "checked-out"],
      ["billing", "no-map"],
      ["gone", "not-found"],
      ["search", "remote-only"],
      ["notifications", "planned"],
    ]);
    const shopMap = a.repos[0].loaded!;
    expect(shopMap.map.components.length).toBeGreaterThan(0);
    expect(a.repos[0].key).toBe("github.com/acme/shop");
    expect(a.repos.slice(1).every((r) => !r.loaded)).toBe(true);
    // billing's checkout doesn't have the URL the workspace gives it
    expect(a.findings).toEqual([expect.objectContaining({ severity: "warning", message: expect.stringContaining("repo billing:") })]);
  });

  it("finds the workspaces a repo belongs to, by path or by git remote", () => {
    const billing = gitRepo(join(tmp, "code/billing"), "https://github.com/acme/billing.git");
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing", repo: "git@github.com:acme/billing.git" });
    const team = join(tmp, "payments-team");
    createWorkspace(team, "Payments team");
    saveWorkspaceRepo(team, { id: "bill", name: "Billing", path: billing });
    createWorkspace(join(tmp, "other"), "Other");

    expect(workspacesForRepo(billing)).toEqual([
      { path: ws, name: "Shop", repoId: "billing" },
      { path: team, name: "Payments team", repoId: "bill" },
    ]);
    expect(workspacesForRepo(gitRepo(join(tmp, "code/unrelated")))).toEqual([]);
  });
});
