import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { saveCodebase } from "../src/codebases.js";
import { connectComponents, isCrossCodebaseLine } from "../src/connect.js";
import { createComponent } from "../src/edit.js";
import { joinWorkspace } from "../src/system.js";
import { assembleWorkspace, createWorkspace, plannedRoot, saveWorkspaceRepo } from "../src/workspace.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));

function repo(dir: string, url: string): string {
  cpSync(fixture, dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", url], { cwd: dir });
  return dir;
}

describe("joining a workspace's repos into one view", () => {
  let tmp: string;
  let shop: string;
  let billing: string;
  let ws: string;
  const saved = process.env.CODEMAP_HOME;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "codemap-system-"));
    process.env.CODEMAP_HOME = join(tmp, "home");
    shop = repo(join(tmp, "code/shop"), "git@github.com:acme/shop.git");
    billing = repo(join(tmp, "code/billing"), "git@github.com:acme/billing.git");
    // shop calls billing's Payments; billing calls shop's Orders back. Each names the other its own way.
    saveCodebase(shop, { id: "billing", name: "Billing service", repo: "https://github.com/acme/billing" });
    connectComponents(shop, { from: "orders", to: "billing:payments", via: "ChargeCustomer", note: "Charges each order over HTTP" });
    saveCodebase(billing, { id: "storefront", name: "Shop", repo: "git@github.com:acme/shop.git" });
    connectComponents(billing, { from: "notifications", to: "storefront:orders", note: "Asks for the order's address" });

    ws = join(tmp, "ws");
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "shop", name: "Shop", repo: "git@github.com:acme/shop.git", path: shop, mine: true });
    saveWorkspaceRepo(ws, { id: "bill", name: "Billing", repo: "git@github.com:acme/billing.git", path: billing, mine: false });
    saveWorkspaceRepo(ws, { id: "search", name: "Search", repo: "git@github.com:acme/search.git" });
    saveWorkspaceRepo(ws, { id: "mailer", name: "Mailer", repo: "not-yet" });
    createComponent(plannedRoot(ws, "mailer"), { id: "sender", label: "Sender", status: "planned", goal: "Send emails" });
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODEMAP_HOME;
    else process.env.CODEMAP_HOME = saved;
    rmSync(tmp, { recursive: true, force: true });
  });

  it("checks a line to another repo's component without that repo's map", async () => {
    const a = await analyze(shop);
    expect(a.findings.filter((f) => f.check === "map")).toEqual([]);
    const line = a.map.lines.find((l) => l.to === "billing:payments")!;
    expect(isCrossCodebaseLine(a.map, line)).toBe(true);
  });

  it("shows each other repo's own components under the codebase this repo knows it by", async () => {
    const view = joinWorkspace(await analyze(shop), assembleWorkspace(ws));
    const ids = view.map.components.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["orders", "billing:payments", "billing:notifications", "mailer:sender"]));
    const pay = view.map.components.find((c) => c.id === "billing:payments")!;
    expect(pay).toMatchObject({ codebase: "billing", foreign: { codebase: "billing", id: "payments", root: billing } });
    expect(pay.foreign!.version).toMatch(/^local/);
    expect(pay.ports.map((p) => [p.name, p.component])).toContainEqual(["ChargeCustomer", "billing:payments"]);
    expect(view.map.components.find((c) => c.id === "mailer:sender")!.foreign).toMatchObject({ planned: true, version: "planned" });

    // Lines both ways, matched by URL whatever each map calls the other.
    const has = (from: string, to: string) => view.map.lines.some((l) => l.from === from && l.to === to);
    expect(has("orders", "billing:payments")).toBe(true);
    expect(has("billing:notifications", "orders")).toBe(true);
    expect(has("billing:orders", "billing:payments")).toBe(true);

    // Codebases: billing is declared here; search and mailer only come from the workspace.
    const cb = (id: string) => view.map.codebases.find((c) => c.id === id)!;
    expect(cb("billing").workspace).toMatchObject({ repoId: "bill", status: "checked-out", mine: false });
    expect(cb("search").workspace).toMatchObject({ status: "remote-only", viewOnly: true });
    expect(cb("mailer").workspace).toMatchObject({ status: "planned", viewOnly: true });

    // One container per repo; the L2 line between shop and billing goes both ways.
    expect(view.containers.map((c) => c.id)).toEqual(expect.arrayContaining(["codebase:.", "codebase:billing", "codebase:search", "codebase:mailer"]));
    const pairs = view.containerLines.map((l) => `${l.from} → ${l.to}`);
    expect(pairs).toEqual(expect.arrayContaining(["codebase:. → codebase:billing", "codebase:billing → codebase:."]));
    expect(view.workspace).toMatchObject({ name: "Shop", home: "shop", movable: {} });
  });
});
