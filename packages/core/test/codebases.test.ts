import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMap } from "../src/map.js";
import { loadConfig } from "../src/config.js";
import { analyze } from "../src/analyze.js";
import { componentBrief, loadBriefInput, systemBrief } from "../src/brief.js";
import { checkConnect, connectComponents, disconnectComponents } from "../src/connect.js";
import { createComponent, moveComponent, updateComponent } from "../src/edit.js";
import { checkCodebaseId, LOCAL_FILE, normalizeRepoUrl, removeCodebase, saveCodebase } from "../src/codebases.js";
import { splitFrontmatter } from "../src/markdown.js";

describe("normalizeRepoUrl", () => {
  it("treats ssh, https and scp-style URLs for the same repo as equal", () => {
    const want = "github.com/acme/billing";
    expect(normalizeRepoUrl("git@github.com:acme/billing.git")).toBe(want);
    expect(normalizeRepoUrl("https://github.com/acme/billing")).toBe(want);
    expect(normalizeRepoUrl("ssh://git@github.com/Acme/billing.git/")).toBe(want);
  });
});

describe("codebases on a copy of fixtures/node-sample", () => {
  const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
  let root: string;
  const map = () => loadMap(root, loadConfig(root).mapRoot);
  const fm = (id: string) => splitFrontmatter(readFileSync(join(root, "docs/arch", id, `${id.split("/").pop()}.md`), "utf8")).frontmatter!;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codemap-codebases-"));
    cpSync(fixture, root, { recursive: true });
    saveCodebase(root, { id: "billing", name: "Billing service", repo: "git@github.com:acme/billing.git", localPath: "../billing" });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps name and repo in system.md, and the local path in a gitignored local.yaml", () => {
    const sys = splitFrontmatter(readFileSync(join(root, "docs/arch/system.md"), "utf8")).frontmatter!;
    expect(sys.codebases).toEqual([{ id: "billing", name: "Billing service", repo: "git@github.com:acme/billing.git" }]);
    expect(readFileSync(join(root, LOCAL_FILE), "utf8")).toContain("billing: ../billing");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(LOCAL_FILE);
    const [c] = map().map.codebases;
    expect(c).toMatchObject({ id: "billing", name: "Billing service", localPath: "../billing", home: false });
    expect(c.resolvedPath).toBe(join(root, "../billing"));
    expect(checkCodebaseId(root, "billing")).toMatch(/already exists/);
  });

  it("puts a new top-level component in a codebase; nested components inherit it without writing it", () => {
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing", covers: ["lib/invoices/**"] });
    createComponent(root, { id: "invoices/pdf", label: "PDF" });
    expect(fm("invoices").codebase).toBe("billing");
    expect(fm("invoices/pdf").codebase).toBeUndefined();
    const components = map().map.components;
    expect(components.find((b) => b.id === "invoices/pdf")?.codebase).toBe("billing");
    expect(() => createComponent(root, { id: "invoices/csv", label: "CSV", codebase: "nope" })).toThrow(/no codebase nope/);
  });

  it("leaves components in another codebase out of this repo's checks", async () => {
    // These covers would match this repo's files if they were treated as local.
    const before = await analyze(root);
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing", covers: ["src/**", "lib/none/**"] });
    const analysis = await analyze(root);
    expect(analysis.filesByComponent["invoices"] ?? []).toEqual([]);
    expect(analysis.findings.filter((f) => f.component === "invoices" || f.target === "invoices")).toEqual([]);
    const overlaps = (a: typeof analysis) => a.findings.filter((f) => f.check === "overlap").length;
    expect(overlaps(analysis)).toBe(overlaps(before));
    expect(analysis.unmapped).toEqual(before.unmapped);
  });

  it("treats a codebase pointing at this repo as home: its components are checked", async () => {
    saveCodebase(root, { id: "shop", name: "Shop", localPath: "." });
    updateComponent(root, "orders", { codebase: "shop" });
    expect(map().map.codebases.find((c) => c.id === "shop")?.home).toBe(true);
    const analysis = await analyze(root);
    expect(analysis.filesByComponent["orders"]?.length).toBeGreaterThan(0);
  });

  it("reports nested components that name a different codebase, and unknown codebases", () => {
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing" });
    createComponent(root, { id: "invoices/pdf", label: "PDF" });
    const file = join(root, "docs/arch/invoices/pdf/pdf.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("kind: module", "codebase: other\nkind: module"));
    const messages = map().findings.map((f) => f.message);
    expect(messages.some((m) => m.includes("unknown codebase other"))).toBe(true);
    expect(messages.some((m) => m.includes("nested components use their parent's codebase"))).toBe(true);
  });

  it("only lets top-level components change codebase", () => {
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing" });
    createComponent(root, { id: "invoices/pdf", label: "PDF" });
    expect(() => updateComponent(root, "invoices/pdf", { codebase: null })).toThrow(/parent's codebase/);
    updateComponent(root, "invoices", { codebase: null });
    expect(fm("invoices").codebase).toBeUndefined();
  });

  it("moving a component in drops its own codebase; moving it out keeps the one it had", () => {
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing" });
    createComponent(root, { id: "invoices/pdf", label: "PDF" });
    const out = moveComponent(root, "invoices/pdf", undefined);
    expect(fm(out.id).codebase).toBe("billing");
    moveComponent(root, "invoices", "orders");
    expect(fm("orders/invoices").codebase).toBeUndefined();
    expect(map().map.components.find((b) => b.id === "orders/invoices")?.codebase).toBeUndefined();
  });

  it("lets you draw a line to a component in another codebase, with a note", () => {
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing" });
    expect(checkConnect(root, { from: "orders", to: "invoices" })).toBeUndefined();
    connectComponents(root, { from: "orders", to: "invoices", note: "Orders posts paid orders to Billing's API" });
    expect(fm("orders").lines).toContainEqual({ to: "invoices", note: "Orders posts paid orders to Billing's API" });
    const brief = componentBrief(loadBriefInput(root), "orders");
    expect(brief).toContain("across codebases");
    disconnectComponents(root, { from: "orders", to: "invoices" });
    expect((fm("orders").lines as { to: string }[] | undefined)?.some((l) => l.to === "invoices")).toBeFalsy();
  });

  it("says where a component's code lives in its brief and the map", () => {
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing", covers: ["lib/invoices/**"] });
    const input = loadBriefInput(root);
    expect(componentBrief(input, "invoices")).toContain("In the **Billing service** codebase, not this repo");
    expect(componentBrief(input, "invoices")).toContain("git@github.com:acme/billing.git");
    expect(systemBrief(input)).toContain("(in Billing service)");
  });

  it("refuses to remove a codebase components still use, then removes it and its local path", () => {
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing" });
    expect(() => removeCodebase(root, "billing", map().map.components)).toThrow(/still in billing/);
    updateComponent(root, "invoices", { codebase: null });
    removeCodebase(root, "billing", map().map.components);
    expect(map().map.codebases).toEqual([]);
    expect(splitFrontmatter(readFileSync(join(root, "docs/arch/system.md"), "utf8")).frontmatter!.codebases).toBeUndefined();
    expect(readFileSync(join(root, LOCAL_FILE), "utf8")).not.toContain("billing");
    expect(existsSync(join(root, LOCAL_FILE))).toBe(true);
  });
});
