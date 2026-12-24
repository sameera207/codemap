import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, renderMap, writeRendered, loadMap, componentStructure, coversForFiles, folderView, groupingClean, structureBrief, tryGrouping, writeGrouping } from "../src/index.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));
let root: string;

function write(file: string, text: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

const component = (id: string, covers: string[], lines = "") =>
  `---\ncodemap: 1\nid: ${id}\nlabel: ${id[0].toUpperCase() + id.slice(1)}\ncovers:\n${covers.map((c) => `  - "${c}"`).join("\n")}\n${lines}---\n\n# ${id}\n`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-structure-"));
  write(".codemap/config.yaml", `codemap: 1\nmap_root: docs/arch\nadapters:\n  - name: node\n    command: node ${adapter}\ninclude:\n  - "src/**"\n`);
  write("package.json", `{ "name": "structure-sample", "private": true, "type": "module" }\n`);
  write("tsconfig.json", `{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true }, "include": ["src"] }\n`);
  // app: a model layer (types, store), two features on it, a loop, an entry point, a test and a readme.
  write("src/app/model/types.ts", "export type Id = string;\n");
  write("src/app/model/store.ts", 'import type { Id } from "./types.js";\nexport const get = (id: Id) => id;\n');
  write("src/app/orders.ts", 'import { get } from "./model/store.js";\nimport type { Id } from "./model/types.js";\nexport const order = (id: Id) => get(id);\n');
  write("src/app/billing.ts", 'import { get } from "./model/store.js";\nimport type { Id } from "./model/types.js";\nexport const bill = (id: Id) => get(id);\n');
  write("src/app/ping.ts", 'import { pong } from "./pong.js";\nexport const ping = (): string => pong();\n');
  write("src/app/pong.ts", 'import { ping } from "./ping.js";\nexport const pong = (): string => (Math.random() > 2 ? ping() : "pong");\n');
  write("src/app/main.ts", 'import { order } from "./orders.js";\nimport { bill } from "./billing.js";\nimport type { Id } from "./model/types.js";\nexport const run = (id: Id) => [order(id), bill(id)];\n');
  write("src/app/orders.test.ts", 'import { order } from "./orders.js";\norder("1");\n');
  write("src/app/README.md", "# app\n");
  write("src/cli/run.ts", 'import { run } from "../app/main.js";\nrun("1");\n');
  write("docs/arch/app/app.md", component("app", ["src/app/**"]));
  write("docs/arch/cli/cli.md", component("cli", ["src/cli/**"], "lines:\n  - { to: app }\n"));
  writeRendered(root, renderMap(root, loadMap(root, "docs/arch").map));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("structure inside a component", () => {
  it("reports references, hubs, loops, layers, entry points and tests", async () => {
    const s = componentStructure(await analyze(root), "app");
    expect(s.files.map((f) => f.file)).toEqual([
      "src/app/billing.ts",
      "src/app/main.ts",
      "src/app/model/store.ts",
      "src/app/model/types.ts",
      "src/app/orders.ts",
      "src/app/ping.ts",
      "src/app/pong.ts",
    ]);
    expect(s.files.find((f) => f.file === "src/app/model/types.ts")).toMatchObject({ loc: 1, imports: [], importedBy: ["src/app/billing.ts", "src/app/main.ts", "src/app/model/store.ts", "src/app/orders.ts"] });
    expect(s.references.find((r) => r.from === "src/app/model/store.ts")).toMatchObject({ to: "src/app/model/types.ts", typeOnly: true });
    expect(s.hubs.map((h) => h.file)).toEqual(["src/app/model/types.ts"]);
    expect(s.cycles).toEqual([["src/app/ping.ts", "src/app/pong.ts"]]);
    expect(s.layers).toEqual([
      ["src/app/model/types.ts", "src/app/ping.ts", "src/app/pong.ts"],
      ["src/app/model/store.ts"],
      ["src/app/billing.ts", "src/app/orders.ts"],
      ["src/app/main.ts"],
    ]);
    expect(s.entryPoints).toEqual([{ file: "src/app/main.ts", from: [{ component: "cli", count: 1 }] }]);
    expect(s.tests).toEqual([{ file: "src/app/orders.test.ts", exercises: ["src/app/orders.ts"] }]);
    expect(s.other).toEqual(["src/app/README.md"]);
    expect(s.unconnected).toEqual([]);

    const text = structureBrief(s);
    expect(text).toContain("Paths below are relative to `src/app/`.");
    expect(text).toContain("- `model/types.ts` (1 lines) ← billing.ts, main.ts, model/store.ts, orders.ts");
    expect(text).toContain("Reference loops (files that can't sit in different groups without a two-way line): `ping.ts`, `pong.ts`.");
    expect(text).toContain("- Entered through: `main.ts` (from cli ×1).");
  });

  it("rolls files up into folders, for components too big to read file by file", async () => {
    const s = componentStructure(await analyze(root), "app");
    const v = folderView(s, 1);
    expect(v.base).toBe("src/app/");
    const model = v.nodes.find((n) => n.path === "src/app/model/");
    expect(model).toMatchObject({ files: 2, tests: 0, loc: 3, hubs: ["src/app/model/types.ts"], uses: [] });
    expect(model!.usedBy).toEqual([
      { from: "src/app/billing.ts", count: 2 },
      { from: "src/app/orders.ts", count: 2 },
      { from: "src/app/main.ts", count: 1 },
    ]);
    expect(v.nodes.find((n) => n.path === "src/app/main.ts")).toMatchObject({ entry: [{ component: "cli", count: 1 }] });
    expect(v.nodes.find((n) => n.path === "src/app/orders.test.ts")).toMatchObject({ files: 0, tests: 1 });
    // ping and pong sit above depth 1, so their loop is a loop between two nodes of the view.
    expect(v.cycles).toEqual([["src/app/ping.ts", "src/app/pong.ts"]]);
    expect(v.crossCycles).toEqual([["src/app/ping.ts", "src/app/pong.ts"]]);
    expect(v.layers[0]).toContain("src/app/model/");

    const text = structureBrief(s, { depth: 1 });
    expect(text).toContain("rolled up into the folders one level below `src/app/`");
    expect(text).toContain("- `model/` (2 files, 3 lines) ← billing.ts ×2, orders.ts ×2, main.ts ×1 · hub: `model/types.ts`");
    expect(text).toContain("- `main.ts` (4 lines) → billing.ts ×1, model/ ×1, orders.ts ×1 · entered from cli ×1");
    expect(text).toContain("- `orders.test.ts` (test)");
    // Small components stay file by file unless a depth is asked for.
    expect(structureBrief(s)).toContain("## Files");
    expect(structureBrief(s, { depth: "files" })).not.toContain("rolled up");
  });

  it("reports what a grouping takes, leaves, breaks and needs", async () => {
    const r = tryGrouping(await analyze(root), "app", [
      { id: "model", label: "Model", covers: ["src/app/model/**"] },
      { id: "orders", label: "Orders", covers: ["src/app/orders*.ts", "src/app/ping.ts"] },
      { id: "pong", label: "Pong", covers: ["src/app/pong.ts", "src/app/gone/**"] },
      { id: "app/cli", label: "Grabby", covers: ["src/cli/**", "src/app/model/types.ts"] },
    ]);
    expect(r.groups.find((g) => g.id === "app/orders")).toMatchObject({ files: ["src/app/orders.ts", "src/app/ping.ts"], tests: ["src/app/orders.test.ts"] });
    expect(r.left).toEqual(["src/app/README.md", "src/app/billing.ts", "src/app/main.ts"]);
    expect(r.overlaps).toEqual([{ file: "src/app/model/types.ts", groups: ["app/model", "app/cli"] }]);
    expect(r.emptyCovers).toEqual([{ group: "app/pong", glob: "src/app/gone/**" }]);
    expect(r.outside).toEqual([{ group: "app/cli", file: "src/cli/run.ts", owner: "cli" }]);
    expect(r.lines.map((l) => `${l.from}->${l.to}`)).toEqual(["app/orders->app/model", "app/orders->app/pong", "app/pong->app/orders"]);
    expect(r.twoWay).toEqual([["app/orders", "app/pong"]]);
    expect(groupingClean(r)).toBe(false);
  });

  it("a clean grouping, written with its lines, keeps `codemap check` clean", async () => {
    const r = tryGrouping(await analyze(root), "app", [
      { id: "model", label: "Model", description: "Ids and the store", covers: ["src/app/model/**"] },
      { id: "features", label: "Features", covers: ["src/app/orders*.ts", "src/app/billing.ts"] },
    ]);
    expect(groupingClean(r)).toBe(true);
    expect(r.lines.map((l) => `${l.from}->${l.to}`)).toEqual(["app/features->app/model"]);

    // As /codemap:describe writes them: one file per nested component, its lines in the frontmatter.
    for (const g of r.groups) {
      const lines = r.lines.filter((l) => l.from === g.id).map((l) => `  - { to: ${l.to} }\n`).join("");
      write(`docs/arch/${g.id}/${g.id.split("/").pop()}.md`, component(g.id, g.covers, lines ? `lines:\n${lines}` : ""));
    }
    writeRendered(root, renderMap(root, loadMap(root, "docs/arch").map));

    const after = await analyze(root);
    expect(after.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(after.findings.filter((f) => f.check === "stale-cover" || f.check === "unmapped")).toEqual([]);
    expect(after.filesByComponent["app/model"]).toEqual(["src/app/model/store.ts", "src/app/model/types.ts"]);
    // The entry point stayed in app, so cli's line to app still allows it.
    expect(after.observed.find((o) => o.from === "cli")).toMatchObject({ to: "app", declared: true });
  });

  it("turns files picked one by one into covers, a whole folder into a glob", async () => {
    const a = await analyze(root);
    expect(coversForFiles(a, ["src/app/model/store.ts", "src/app/model/types.ts"])).toEqual(["src/app/model/**"]);
    // src/app holds other files, so these stay as paths.
    expect(coversForFiles(a, ["src/app/pong.ts", "src/app/ping.ts"])).toEqual(["src/app/ping.ts", "src/app/pong.ts"]);
  });

  it("writeGrouping checks every ID before writing anything", () => {
    const grouping = (id: string) => ({ parent: "app", groups: [{ id: "app/ok", label: "Ok", covers: ["src/app/ping.ts"] }, { id, label: "X", covers: ["src/app/pong.ts"] }], lines: [] });
    expect(() => writeGrouping(root, grouping("app/model"))).toThrow(/already exists/);
    expect(() => writeGrouping(root, grouping("cli/x"))).toThrow(/not directly inside app/);
    expect(() => writeGrouping(root, { ...grouping("app/x"), lines: [{ from: "app/ok", to: "cli" }] })).toThrow(/not between the new components/);
    expect(loadMap(root, "docs/arch").map.components.some((b) => b.id === "app/ok")).toBe(false);
  });

  it("`brief --internal --depth` rolls up into folders, or lists every file", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, "brief", "app", "--internal", ...args, "--repo", root], { encoding: "utf8" });
    const folders = run("--depth", "1");
    expect(folders.status).toBe(0);
    expect(folders.stdout).toContain("## Folders");
    expect(folders.stdout).toContain("- `ping.ts` (2 lines) → pong.ts ×1 ← pong.ts ×1");
    expect(run("--depth", "files").stdout).toContain("## Files");
    const json = JSON.parse(run("--depth", "1", "--format", "json").stdout) as { folderView?: { depth: number } };
    expect(json.folderView?.depth).toBe(1);
    const bad = run("--depth", "0");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--depth is a whole number");
  });

  it("`brief --internal --grouping --write` writes a clean grouping with its lines", async () => {
    const file = join(root, "grouping.json");
    writeFileSync(file, JSON.stringify({ description: "The sample app", groups: [{ id: "ping", label: "Ping", covers: ["src/app/ping.ts"] }, { id: "pong", label: "Pong", covers: ["src/app/pong.ts"] }] }));
    const r = spawnSync(process.execPath, [cli, "brief", "app", "--internal", "--grouping", file, "--write", "--repo", root], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("wrote docs/arch/app/ping/ping.md");
    expect(readFileSync(join(root, "docs/arch/app/ping/ping.md"), "utf8")).toContain("kind: module\ncovers:\n  - \"src/app/ping.ts\"\nlines:\n  - { to: app/pong }\n");
    expect(loadMap(root, "docs/arch").map.components.find((b) => b.id === "app")?.description).toBe("The sample app");
    const after = await analyze(root);
    expect(after.findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("`open --describe` hands a proposal to the editor and waits for what's written", async () => {
    const pending = (f: string) => join(root, ".codemap/pending", f);
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--repo", root], { encoding: "utf8" });
    expect(run("open", "--describe", "nope").stderr).toContain("no component nope");
    expect(run("open", "--describe", "app", "--change", "x").status).toBe(2);

    // An editor is open (its pid file names a live process): the proposal goes to it, and the wait ends when it answers.
    mkdirSync(join(root, ".codemap/pending"), { recursive: true });
    writeFileSync(pending("editor.json"), JSON.stringify({ pid: process.pid }));
    const file = join(root, "proposal.json");
    writeFileSync(file, JSON.stringify([{ id: "main", label: "Main", covers: ["src/app/main.ts"] }]));
    const child = spawn(process.execPath, [cli, "open", "--describe", "app", "--grouping", file, "--wait", "--repo", root]);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const exited = new Promise((r) => child.on("close", r));
    for (let i = 0; i < 100 && !existsSync(pending("describe.json")); i++) await new Promise((r) => setTimeout(r, 50));
    expect(JSON.parse(readFileSync(pending("describe.json"), "utf8"))).toMatchObject({ component: "app", groups: [{ id: "main" }], pid: child.pid });
    writeFileSync(pending("described.json"), JSON.stringify({ component: "app", outcome: "written", groups: [{ id: "app/main", label: "Main", covers: ["src/app/main.ts"] }], lines: [] }));
    expect(await exited).toBe(0);
    expect(out).toContain("The engineer wrote 1 nested component in app:");
    expect(out).toContain("- **Main** `app/main`");
    expect(existsSync(pending("described.json"))).toBe(false);
    rmSync(join(root, ".codemap/pending"), { recursive: true, force: true });
  });
});
