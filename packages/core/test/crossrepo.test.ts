import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { saveCodebase } from "../src/codebases.js";
import { approveUse, connectAcross, portDiff, readUses } from "../src/crossrepo.js";
import { createWorkspace, saveWorkspaceRepo } from "../src/workspace.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const PORT = "docs/arch/payments/ports/charge_customer.yaml";

function repo(dir: string, url: string): string {
  cpSync(fixture, dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", url], { cwd: dir });
  return dir;
}

describe("lines to another repo's port over time", () => {
  let tmp: string;
  let shop: string;
  let billing: string;
  const saved = process.env.CODEMAP_HOME;
  const edit = (f: (text: string) => string) => writeFileSync(join(billing, PORT), f(readFileSync(join(billing, PORT), "utf8")));
  const cross = async (strict = false) => {
    const a = await analyze(shop, { strict });
    return { line: a.crossRepo.find((l) => l.to === "billing:payments")!, findings: a.findings.filter((f) => f.check === "cross-repo") };
  };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "codemap-cross-"));
    process.env.CODEMAP_HOME = join(tmp, "home");
    shop = repo(join(tmp, "shop"), "git@github.com:acme/shop.git");
    billing = repo(join(tmp, "billing"), "git@github.com:acme/billing.git");
    saveCodebase(shop, { id: "billing", name: "Billing", repo: "git@github.com:acme/billing.git", localPath: billing });
    connectAcross(shop, { from: "orders", to: "billing:payments", via: "ChargeCustomer", note: "Charges each order" });
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODEMAP_HOME;
    else process.env.CODEMAP_HOME = saved;
    rmSync(tmp, { recursive: true, force: true });
  });

  it("records the port when the line is drawn, and finds nothing while it's unchanged", async () => {
    const rec = readUses(shop)["billing:ChargeCustomer"];
    expect(rec).toMatchObject({ version: "1.0.0", component: "payments" });
    expect(rec.operations[0].name).toBe("charge");
    expect(readFileSync(join(shop, ".codemap/ports.lock"), "utf8")).toMatch(/^uses:\n/);
    const { line, findings } = await cross();
    expect(line).toMatchObject({ status: "ok", recorded: "1.0.0", current: "1.0.0" });
    expect(line.version).toMatch(/^local/);
    expect(findings).toEqual([]);
  });

  it("marks a non-breaking change updated, with no finding, until it's accepted", async () => {
    edit((t) => t.replace("version: 1.0.0", "version: 1.1.0").replace("      idempotencyKey:", "      note: { type: string, optional: true }\n      idempotencyKey:"));
    const { line, findings } = await cross();
    expect(line).toMatchObject({ status: "updated", nonBreaking: ["charge: optional input note added"], recorded: "1.0.0", current: "1.1.0" });
    expect(findings).toEqual([]);
    approveUse(shop, "billing:ChargeCustomer");
    expect((await cross()).line.status).toBe("ok");
  });

  it("warns about a breaking change, and fails under strict", async () => {
    edit((t) => t.replace("version: 1.0.0", "version: 2.0.0").replace("      amountCents: int", "      amountCents: int\n      currency: string"));
    const { line, findings } = await cross();
    expect(line).toMatchObject({ status: "broken", breaking: ["charge: required input currency added"] });
    expect(findings).toEqual([expect.objectContaining({ severity: "warning", component: "orders", message: expect.stringContaining("required input currency added") })]);
    expect((await cross(true)).findings[0].severity).toBe("error");
  });

  it("follows a port that moved to another component, re-pointing the line on approve", async () => {
    mkdirSync(join(billing, "docs/arch/payments/charging/ports"), { recursive: true });
    writeFileSync(join(billing, "docs/arch/payments/charging/charging.md"), "---\ncodemap: 1\nlabel: Charging\nports:\n  - ports/charge_customer.yaml\n---\n");
    renameSync(join(billing, PORT), join(billing, "docs/arch/payments/charging/ports/charge_customer.yaml"));
    writeFileSync(join(billing, "docs/arch/payments/charging/ports/charge_customer.yaml"), readFileSync(join(billing, "docs/arch/payments/charging/ports/charge_customer.yaml"), "utf8").replace("component: payments", "component: payments/charging"));
    writeFileSync(join(billing, "docs/arch/payments/payments.md"), readFileSync(join(billing, "docs/arch/payments/payments.md"), "utf8").replace("  - ports/charge_customer.yaml\n", ""));
    const { line, findings } = await cross(true);
    expect(line).toMatchObject({ status: "moved", movedTo: "billing:payments/charging" });
    expect(findings[0].severity).toBe("warning");
    approveUse(shop, "billing:ChargeCustomer");
    expect(readFileSync(join(shop, "docs/arch/orders/orders.md"), "utf8")).toContain("to: billing:payments/charging");
    const a = await analyze(shop);
    expect(a.crossRepo.find((l) => l.via === "ChargeCustomer")!.status).toBe("ok");
  });

  it("reports a removed port, and stays a warning when the other map can't be read", async () => {
    writeFileSync(join(billing, "docs/arch/payments/payments.md"), readFileSync(join(billing, "docs/arch/payments/payments.md"), "utf8").replace("  - ports/charge_customer.yaml\n", ""));
    expect((await cross()).line.status).toBe("removed");
    saveCodebase(shop, { id: "billing", name: "Billing", repo: "git@github.com:acme/billing.git", localPath: "" });
    const { line, findings } = await cross(true);
    expect(line.status).toBe("not-checked");
    expect(findings).toEqual([expect.objectContaining({ severity: "warning", message: expect.stringContaining("can't be read here") })]);
  });

  it("waits for a port handed over as a goal, and says when it has arrived", async () => {
    connectAcross(shop, { from: "notifications", to: "billing:payments", via: "RefundOrder", note: "Refunds a cancelled order" });
    expect(readUses(shop)["billing:RefundOrder"]).toMatchObject({ waiting: true });
    let a = await analyze(shop);
    expect(a.crossRepo.find((l) => l.via === "RefundOrder")!.status).toBe("waiting");
    writeFileSync(join(billing, "docs/arch/payments/ports/refund_order.yaml"), "codemap: 1\nname: RefundOrder\ncomponent: payments\ndirection: inbound\nversion: 1.0.0\noperations:\n  - name: refund\n    input: { orderId: string }\n");
    writeFileSync(join(billing, "docs/arch/payments/payments.md"), readFileSync(join(billing, "docs/arch/payments/payments.md"), "utf8").replace("ports:\n", "ports:\n  - ports/refund_order.yaml\n"));
    a = await analyze(shop);
    expect(a.crossRepo.find((l) => l.via === "RefundOrder")!.status).toBe("arrived");
    approveUse(shop, "billing:RefundOrder");
    expect(readUses(shop)["billing:RefundOrder"]).toMatchObject({ version: "1.0.0", component: "payments" });
  });

  it("warns the providing repo about a breaking change to a port its callers recorded", async () => {
    const ws = join(tmp, "ws");
    createWorkspace(ws, "Shop");
    saveWorkspaceRepo(ws, { id: "shop", name: "Shop", repo: "git@github.com:acme/shop.git", path: shop });
    saveWorkspaceRepo(ws, { id: "billing", name: "Billing", repo: "git@github.com:acme/billing.git", path: billing });
    saveCodebase(shop, { id: "billing", name: "Billing", repo: "git@github.com:acme/billing.git" });
    expect((await analyze(billing)).findings.filter((f) => f.check === "cross-repo")).toEqual([]);
    edit((t) => t.replace("      customerId: string\n", ""));
    const f = (await analyze(billing)).findings.filter((x) => x.check === "cross-repo");
    expect(f).toEqual([expect.objectContaining({ severity: "warning", component: "payments", message: expect.stringMatching(/^breaking change to ChargeCustomer: Shop's orders uses 1.0.0 \(charge: input customerId removed\)/) })]);
  });
});

describe("portDiff (SPEC §7.3)", () => {
  const op = (input: Record<string, unknown>, output: Record<string, unknown> = {}, errors: string[] = []) => ({ operations: [{ name: "go", input, output, errors }] }) as never;
  it("sorts changes into breaking and not", () => {
    expect(portDiff(op({ a: { type: "enum", enum: ["x"] } }, { s: { type: "enum", enum: ["ok"] } }), op({ a: { type: "enum", enum: ["x", "y"] } }, { s: { type: "enum", enum: ["ok", "late"] } }, ["Busy"]))).toEqual({
      breaking: ["go: output s can now be late"],
      nonBreaking: ["go: input a can now be y", "go: may now fail with Busy"],
    });
    expect(portDiff(op({ a: { type: "string", optional: true } }), op({ a: { type: "int" } })).breaking).toEqual(["go: input a changed type string? → int", "go: input a is now required"]);
    expect(portDiff(op({}), { operations: [] } as never).breaking).toEqual(["operation go removed or renamed"]);
  });
});
