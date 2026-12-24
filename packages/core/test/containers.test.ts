import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { loadConfig } from "../src/config.js";
import { levelOf } from "../src/containers.js";
import { connectComponents } from "../src/connect.js";
import { saveCodebase } from "../src/codebases.js";
import { createComponent, moveComponent, updateComponent } from "../src/edit.js";
import { loadMap } from "../src/map.js";
import { splitFrontmatter } from "../src/markdown.js";
import { renderInside, renderSystem, renderSystemInsides } from "../src/render.js";
import { containerBrief, findContainer, loadBriefInput, systemBrief } from "../src/brief.js";
import { execFileSync, spawnSync } from "node:child_process";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));

describe("containers on fixtures/node-sample as is", async () => {
  const a = await analyze(fixture);

  it("treats the repo as one container named after the system, with datastores and externals beside it", () => {
    expect(a.containers).toMatchObject([
      { id: "codebase:.", label: "Node Sample", codebase: ".", virtual: false, components: ["legacy", "notifications", "orders", "payments", "shared"] },
    ]);
    expect(a.containerOf.stripe).toBe("stripe");
    expect(a.containerOf.orders).toBe("codebase:.");
    expect(a.containers[0].files).toBe(Object.values(a.filesByComponent).flat().length);
  });

  it("rolls up the lines that leave the container", () => {
    // payments imports the stripe package it's allowed to (one reference); the line it draws is behind the roll-up.
    expect(a.containerLines).toEqual([{ from: "codebase:.", to: "stripe", refs: 1, status: "present", lines: ["line:payments->stripe:PaymentGateway"] }]);
  });

  it("works out levels", () => {
    expect(levelOf(a, "codebase:.")).toBe(2);
    expect(levelOf(a, "stripe")).toBe(2);
    expect(levelOf(a, "orders")).toBe(3);
    expect(levelOf(a, "nope")).toBeUndefined();
  });
});

describe("virtual containers on a copy of fixtures/node-sample", () => {
  let root: string;
  const fm = (id: string) => splitFrontmatter(readFileSync(join(root, "docs/arch", id, `${id.split("/").pop()}.md`), "utf8")).frontmatter!;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codemap-containers-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    // Two virtual containers carved in this repo, and one other codebase.
    createComponent(root, { id: "commerce", label: "Commerce", container: true });
    createComponent(root, { id: "messaging", label: "Messaging", container: true });
    moveComponent(root, "orders", "commerce");
    moveComponent(root, "payments", "commerce");
    moveComponent(root, "notifications", "messaging");
    saveCodebase(root, { id: "billing", name: "Billing service" });
    createComponent(root, { id: "invoices", label: "Invoices", codebase: "billing" });
    connectComponents(root, { from: "commerce/orders", to: "invoices", note: "Orders posts paid orders to Billing" });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("writes container: true and reads it back", () => {
    expect(fm("commerce").container).toBe(true);
    expect(loadMap(root, "docs/arch").map.components.find((c) => c.id === "commerce")?.container).toBe(true);
  });

  it("frames the repo's virtual containers, puts the rest in Ungrouped, and keeps the other codebase as one container", async () => {
    const a = await analyze(root);
    expect(a.containers.map(({ id, label, codebase, virtual, components }) => ({ id, label, codebase, virtual, components }))).toEqual([
      { id: "commerce", label: "Commerce", codebase: ".", virtual: true, components: ["commerce"] },
      { id: "messaging", label: "Messaging", codebase: ".", virtual: true, components: ["messaging"] },
      { id: "ungrouped:.", label: "Ungrouped", codebase: ".", virtual: true, components: ["legacy", "shared"] },
      { id: "codebase:billing", label: "Billing service", codebase: "billing", virtual: false, components: ["invoices"] },
    ]);
    expect(a.containerOf["commerce/orders"]).toBe("commerce");
    expect(a.containers.find((c) => c.id === "commerce")?.files).toBe(2);
    expect(levelOf(a, "commerce")).toBe(2);
    expect(levelOf(a, "commerce/orders")).toBe(3);
  });

  it("rolls L3 lines up into one L2 line per container pair, the worst status winning", async () => {
    const a = await analyze(root);
    const line = (from: string, to: string) => a.containerLines.find((l) => l.from === from && l.to === to);
    const toMessaging = a.observed.find((o) => o.from === "commerce/orders" && o.to === "messaging/notifications")!;
    expect(line("commerce", "messaging")).toEqual({ from: "commerce", to: "messaging", refs: toMessaging.count, status: "violation", lines: ["observed:commerce/orders->messaging/notifications"] });
    expect(line("commerce", "codebase:billing")).toMatchObject({ status: "cross-codebase", refs: 0 });
    expect(line("commerce", "stripe")).toMatchObject({ status: "present" });
    // Within one container nothing rolls up.
    expect(a.containerLines.some((l) => l.from === l.to)).toBe(false);
    const toShared = a.observed.filter((o) => o.to === "shared" && o.from.startsWith("commerce/"));
    expect(line("commerce", "ungrouped:.")).toMatchObject({ status: "present", refs: toShared.reduce((n, o) => n + o.count, 0) });
  });

  it("names the two containers first when a reference crosses a container boundary", async () => {
    const a = await analyze(root);
    const f = a.findings.find((f) => f.check === "boundary")!;
    expect(f).toMatchObject({ fromContainer: "commerce", toContainer: "messaging" });
    expect(f.message).toMatch(/^Commerce reaches into Messaging: src\/orders\/checkout\.ts:2/);
    expect(a.containers.find((c) => c.id === "commerce")?.errors).toBeGreaterThan(0);
  });

  it("warns about ungrouped top-level modules only when container-ungrouped is on", async () => {
    expect((await analyze(root)).findings.some((f) => f.check === "container-ungrouped")).toBe(false);
    appendFileSync(join(root, ".codemap/config.yaml"), "\nchecks:\n  container-ungrouped: true\n");
    expect(loadConfig(root).checks).toEqual({ "container-ungrouped": true });
    const warned = (await analyze(root)).findings.filter((f) => f.check === "container-ungrouped");
    expect(warned.map((f) => f.component)).toEqual(["legacy"]); // shared is a library
  });

  it("allows containers only on top-level modules", () => {
    expect(() => createComponent(root, { id: "commerce/carts", label: "Carts", container: true })).toThrow(/top level/);
    expect(() => createComponent(root, { id: "ledger", label: "Ledger", kind: "database", container: true })).toThrow(/kind must be module/);
    expect(() => updateComponent(root, "commerce/orders", { container: true })).toThrow(/top level/);

    const file = join(root, "docs/arch/commerce/orders/orders.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("label: Orders", "label: Orders\ncontainer: true"));
    const stripe = join(root, "docs/arch/stripe/stripe.md");
    writeFileSync(stripe, readFileSync(stripe, "utf8").replace("kind: external", "kind: external\ncontainer: true"));
    const messages = loadMap(root, "docs/arch").findings.map((f) => f.message);
    expect(messages).toContain("Containers sit at the top level; move `commerce/orders` out first.");
    expect(messages).toContain("container stripe is a external: a container's kind must be `module`");
  });

  it("clears container: true when a container moves inside another component, and says so", () => {
    const moved = moveComponent(root, "messaging", "commerce");
    expect(moved.notice).toMatch(/no longer a container/);
    expect(fm("commerce/messaging").container).toBeUndefined();
    expect(moveComponent(root, "commerce/messaging", undefined).notice).toBeUndefined();
  });

  it("turns a component into a container and back", () => {
    updateComponent(root, "legacy", { container: true });
    expect(fm("legacy").container).toBe(true);
    updateComponent(root, "legacy", { container: false });
    expect(fm("legacy").container).toBeUndefined();
  });

  it("renders L2 in system.md and each container's L3 in its own file", () => {
    const { map } = loadMap(root, "docs/arch");
    const l2 = renderSystem(map);
    // This repo's frame holds its virtual containers and Ungrouped; the other codebase is one box.
    expect(l2).toContain('subgraph codebase__["Node Sample · this repo"]');
    expect(l2).toMatch(/commerce\["Commerce"\][\s\S]*messaging\["Messaging"\][\s\S]*ungrouped__\["Ungrouped \(2\)"\][\s\S]*\n  end/);
    expect(l2).toContain('codebase_billing["Billing service · other repo"]');
    expect(l2).toContain('stripe[("Stripe")]');
    // Declared lines rolled up to containers: commerce/orders → invoices is drawn commerce → billing.
    expect(l2).toContain("commerce -->|Orders posts paid orders to Billing| codebase_billing");
    expect(l2).toContain("commerce -->|PaymentGateway| stripe");
    expect(l2).toContain("class commerce,messaging virtual");
    // Carved codebases have no Inside section; Billing (one container) does.
    expect(renderSystemInsides(map).map((v) => v.title)).toEqual(["Inside Billing service"]);

    const l3 = renderInside(map, "commerce");
    expect(l3).toContain('subgraph commerce["Commerce"]');
    expect(l3).toContain('commerce_orders["Orders"]');
    // Neighbours outside are ghosts: the other container and the external.
    expect(l3).toContain('codebase_billing["Billing service ↗"]');
    expect(l3).toContain('stripe[("Stripe ↗")]');
    expect(l3).toContain("commerce_payments -->|PaymentGateway| stripe");
    expect(l3).toMatch(/class .*codebase_billing.* ghost/);
  });

  it("briefs a container: its components, and its declared lines out and in, by the container at the other end", () => {
    const input = loadBriefInput(root);
    expect(findContainer(input.map, "Commerce")?.id).toBe("commerce");
    expect(findContainer(input.map, "ungrouped")?.id).toBe("ungrouped:.");
    expect(findContainer(input.map, "codebase:billing")?.label).toBe("Billing service");
    const text = containerBrief(input, "commerce");
    expect(text).toContain("# Commerce (container)");
    expect(text).toContain("virtual container in **Node Sample** (this repo) · 2 components");
    expect(text).toMatch(/## Components\n\n- \*\*Orders\*\* `commerce\/orders` — `src\/orders\/\*\*` \(\d+ files?\)/);
    expect(text).toContain("- **Billing service** `codebase:billing` (container)\n  - `commerce/orders` → `invoices`: Orders posts paid orders to Billing");
    expect(text).toContain("- **Stripe** `stripe` (external)\n  - `commerce/payments` → `stripe` via PaymentGateway");
    expect(containerBrief(input, "codebase:billing")).toContain("## Used by (declared lines in)\n\n- **Commerce** `commerce` (container)");
  });

  it("lists components under their containers in the system brief and the list, and routes `brief <container>`", () => {
    const text = systemBrief(loadBriefInput(root));
    expect(text).toContain("`codemap brief <container>`");
    expect(text).toMatch(/- \*\*Commerce\*\* `commerce`[\s\S]*\n  - \*\*Orders\*\* `commerce\/orders`/);
    expect(text).toContain("- **Ungrouped** `ungrouped:.` (top-level components not in a container yet)\n  - **Legacy** `legacy`");
    const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const list = JSON.parse(execFileSync(process.execPath, [cli, "brief", "--list", "--format", "json"], { cwd: root, encoding: "utf8" }));
    expect(list.find((b: { id: string }) => b.id === "commerce")).toMatchObject({ container: "commerce", isContainer: true });
    expect(list.find((b: { id: string }) => b.id === "legacy")).toMatchObject({ container: "ungrouped:.", containerLabel: "Ungrouped" });
    expect(execFileSync(process.execPath, [cli, "brief", "Ungrouped"], { cwd: root, encoding: "utf8" })).toContain("# Ungrouped (container)");
    expect(execFileSync(process.execPath, [cli, "brief", "commerce/orders"], { cwd: root, encoding: "utf8" })).toContain("# Orders");
    const bad = spawnSync(process.execPath, [cli, "open", "--level", "3"], { cwd: root, encoding: "utf8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--level takes 2");
  });
});
