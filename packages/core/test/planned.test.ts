import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createComponent } from "../src/edit.js";
import { loadMap } from "../src/map.js";
import { createWorkspace, linkPlannedRepo, plannedRoot, readWorkspace, saveWorkspaceRepo } from "../src/workspace.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

describe("planned codebases", () => {
  let tmp: string;
  let ws: string;
  const saved = process.env.CODEMAP_HOME;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "codemap-planned-"));
    process.env.CODEMAP_HOME = join(tmp, "home");
    ws = join(tmp, "ws");
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "mailer", name: "Mailer", repo: "not-yet" });
    createComponent(plannedRoot(ws, "mailer"), { id: "sender", label: "Sender", status: "planned", goal: "Send emails" });
    createComponent(plannedRoot(ws, "mailer"), { id: "sender/templates", label: "Templates", status: "planned", goal: "Render templates" });
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODEMAP_HOME;
    else process.env.CODEMAP_HOME = saved;
    rmSync(tmp, { recursive: true, force: true });
  });

  it("moves the planned components into a new repo's map, on a branch, and links it", () => {
    const repo = join(tmp, "mailer");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "T");
    git(repo, "remote", "add", "origin", "git@github.com:acme/mailer.git");
    writeFileSync(join(repo, "README.md"), "# Mailer\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");

    const r = linkPlannedRepo(ws, "mailer", { path: repo });
    expect(r).toMatchObject({ root: repo, moved: ["sender"], branch: "codemap/mailer-map", createdBranch: true });
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("codemap/mailer-map");
    const ids = loadMap(repo, "docs/arch").map.components.map((c) => c.id).sort();
    expect(ids).toEqual(["sender", "sender/templates"]);
    expect(existsSync(join(repo, ".codemap/config.yaml"))).toBe(true);
    expect(existsSync(plannedRoot(ws, "mailer"))).toBe(false);
    expect(readWorkspace(ws).repos).toEqual([{ id: "mailer", name: "Mailer", repo: "git@github.com:acme/mailer.git", path: repo, mine: true, planned: false }]);
    expect(() => linkPlannedRepo(ws, "mailer", { path: repo })).toThrow(/already linked/);
  });

  it("makes a new folder a git repo, and writes where it is when there's uncommitted work", () => {
    const fresh = linkPlannedRepo(ws, "mailer", { path: join(tmp, "new-mailer") });
    expect(fresh).toMatchObject({ moved: ["sender"], createdBranch: false });
    expect(existsSync(join(tmp, "new-mailer/.git"))).toBe(true);
    expect(readFileSync(join(tmp, "new-mailer/docs/arch/sender/sender.md"), "utf8")).toContain("status: planned");
  });

  it("refuses to overwrite a component the repo's map already has", () => {
    const repo = join(tmp, "mailer");
    mkdirSync(join(repo, "docs/arch/sender"), { recursive: true });
    git(repo, "init", "-q");
    mkdirSync(join(repo, ".codemap"));
    writeFileSync(join(repo, "docs/arch/sender/sender.md"), "---\nlabel: Sender\n---\n");
    expect(() => linkPlannedRepo(ws, "mailer", { path: repo })).toThrow(/already has sender/);
    expect(existsSync(plannedRoot(ws, "mailer"))).toBe(true);
  });
});
