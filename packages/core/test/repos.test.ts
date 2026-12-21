import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { changeBrief, loadBriefInput } from "../src/brief.js";
import { initMap, saveCodebase } from "../src/codebases.js";
import { connectComponents } from "../src/connect.js";
import { createChange, createComponent, setChangeRepo } from "../src/edit.js";
import { guessMine, ownersOf } from "../src/github.js";
import { loadMap } from "../src/map.js";
import { moveToRepo, planMove } from "../src/migrate.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let tmp: string;
let shop: string;
const saved = process.env.CODEMAP_HOME;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "codemap-repos-"));
  process.env.CODEMAP_HOME = join(tmp, "home");
  shop = join(tmp, "shop");
  cpSync(fixture, shop, { recursive: true });
  git(shop, "init", "-q");
  git(shop, "remote", "add", "origin", "git@github.com:acme/shop.git");
});
afterEach(() => {
  if (saved === undefined) delete process.env.CODEMAP_HOME;
  else process.env.CODEMAP_HOME = saved;
  rmSync(tmp, { recursive: true, force: true });
});

describe("a change across repos", () => {
  it("lists the other repos it spans, their PRs and which goes first", () => {
    saveCodebase(shop, { id: "billing", name: "Billing service", repo: "git@github.com:acme/billing.git" });
    createChange(shop, { id: "refunds", title: "Refunds" });
    setChangeRepo(shop, "refunds", { codebase: "billing", first: true });
    setChangeRepo(shop, "refunds", { codebase: "billing", pr: "https://github.com/acme/billing/pull/7" });
    expect(loadMap(shop, "docs/arch").map.changes[0].repos).toEqual([{ codebase: "billing", pr: "https://github.com/acme/billing/pull/7", first: true }]);
    const brief = changeBrief(loadBriefInput(shop), "refunds");
    expect(brief).toContain("## Other repos");
    expect(brief).toContain("**Billing service** `billing` (git@github.com:acme/billing.git) — goes first: it provides what this repo's part uses — PR: https://github.com/acme/billing/pull/7");
    expect(() => setChangeRepo(shop, "refunds", { codebase: "nope" })).toThrow(/isn't another repo/);
    setChangeRepo(shop, "refunds", { codebase: "billing", remove: true });
    expect(loadMap(shop, "docs/arch").map.changes[0].repos).toBeUndefined();
  });
});

describe("CODEOWNERS", () => {
  it("finds who owns the map root, the last matching rule winning, and guesses whose repo it is", () => {
    writeFileSync(join(shop, "CODEOWNERS"), "* @acme/everyone\n/docs/arch/ @acme/billing @sam\n*.md @acme/docs\n");
    expect(ownersOf(shop, "docs/arch/payments/payments.md")).toEqual(["@acme/docs"]);
    expect(ownersOf(shop, "docs/arch/payments/ports/x.yaml")).toEqual(["@acme/billing", "@sam"]);
    writeFileSync(join(shop, "CODEOWNERS"), "* @acme/everyone\ndocs/arch/ @acme/billing\n");
    expect(guessMine(shop, { login: "sam", teams: ["@acme/billing"] })).toMatchObject({ mine: true, owners: ["@acme/billing"] });
    expect(guessMine(shop, { login: "sam", teams: ["@acme/web"] })).toMatchObject({ mine: false });
    expect(guessMine(shop, null).mine).toBeUndefined();
    rmSync(join(shop, "CODEOWNERS"));
    expect(guessMine(shop, { login: "sam", teams: [] })).toEqual({ owners: [], reason: "it has no CODEOWNERS file" });
  });
});

describe("moving label components into their repo's own map", () => {
  it("writes them there, removes them here, and re-points the lines both ways", async () => {
    const billing = join(tmp, "billing");
    mkdirSync(billing);
    git(billing, "init", "-q", "-b", "main");
    git(billing, "config", "user.email", "t@example.com");
    git(billing, "config", "user.name", "T");
    git(billing, "remote", "add", "origin", "git@github.com:acme/billing.git");
    initMap(billing);
    git(billing, "add", "-A");
    git(billing, "commit", "-q", "-m", "map");

    saveCodebase(shop, { id: "billing", name: "Billing", repo: "git@github.com:acme/billing.git", localPath: billing });
    createComponent(shop, { id: "invoices", label: "Invoices", codebase: "billing", covers: ["lib/invoices/**"] });
    createComponent(shop, { id: "invoices/pdf", label: "PDF" });
    connectComponents(shop, { from: "orders", to: "invoices", note: "Asks for an invoice" });
    connectComponents(shop, { from: "invoices", to: "orders", note: "Reads the order" });

    expect(planMove(shop, "billing")).toMatchObject({ components: ["invoices"], linesHere: 1, linesBack: 1, dropped: [] });
    const r = moveToRepo(shop, "billing");
    expect(r).toMatchObject({ branch: "codemap/from-node-sample", createdBranch: true });

    const theirs = loadMap(billing, "docs/arch").map;
    expect(theirs.components.map((c) => [c.id, c.codebase]).sort()).toEqual([
      ["invoices", undefined],
      ["invoices/pdf", undefined],
    ]);
    expect(theirs.codebases.find((c) => !c.home)).toMatchObject({ id: "node-sample", repo: "git@github.com:acme/shop.git" });
    expect(theirs.lines.map((l) => `${l.from} → ${l.to}`)).toEqual(["invoices → node-sample:orders"]);
    expect(readFileSync(join(billing, "docs/arch/invoices/invoices.md"), "utf8")).not.toContain("codebase:");

    expect(existsSync(join(shop, "docs/arch/invoices"))).toBe(false);
    const ours = await analyze(shop);
    expect(ours.map.lines.find((l) => l.from === "orders" && l.note)).toMatchObject({ to: "billing:invoices" });
    expect(ours.findings.filter((f) => f.check === "map")).toEqual([]);
    expect(() => planMove(shop, "billing")).toThrow(/keeps no components/);
  });
});
