import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runConformance } from "../src/conformance.js";
import type { Edge } from "../src/index.js";

const EDGES: Edge[] = [
  { from: "a.x", to: "b.x", kind: "import", line: 1 },
  { from: "a.x", to: "b.x", kind: "import", line: 2 },
  { from: "b.x", package: "stripe", kind: "package", line: 1 },
];
const SIGNATURES = [{ name: "charge", arity: 1, params: [{ name: "id", kind: "req" as const }] }];
const EXPECTED = { edges: EDGES, signatures: [{ file: "b.x", symbol: "charge", signatures: SIGNATURES }] };

let dir: string;
let sample: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codemap-conformance-"));
  sample = join(dir, "sample");
  mkdirSync(sample);
  writeFileSync(join(sample, "a.x"), "use b\nuse b\n");
  writeFileSync(join(sample, "b.x"), "use stripe\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A conforming adapter, with parts of it replaced to break it. */
function adapter(broken: { describe?: object; edges?: string; before?: string; fallback?: string } = {}): string[] {
  const file = join(dir, "adapter.mjs");
  writeFileSync(
    file,
    `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
const at = args.indexOf("--files");
const files = at < 0 ? undefined : args.slice(at + 1);
const all = ${JSON.stringify(EDGES)};
${broken.before ?? ""}
if (command === "describe") console.log(${JSON.stringify(JSON.stringify({ contract: 1, language: "x", extensions: [".x"], commands: ["edges", "signatures"], ...broken.describe }))});
else if (command === "edges") console.log(JSON.stringify(${broken.edges ?? "all.filter((e) => !files || files.includes(e.from))"}));
else if (command === "signatures") console.log(${JSON.stringify(JSON.stringify(SIGNATURES))});
else ${broken.fallback ?? "process.exit(2)"};
`,
  );
  return [process.execPath, file];
}

const failures = (command: string[], expected: Parameters<typeof runConformance>[2] = EXPECTED) =>
  Object.fromEntries(runConformance(command, sample, expected).filter((r) => r.problems.length).map((r) => [r.name, r.problems.join("\n")]));

const SCOPED = "edges --files gives exactly those files' edges";
const PATHS = "edges name real files, relative to the root";

describe("conformance suite", () => {
  it("passes an adapter that conforms", () => {
    expect(failures(adapter())).toEqual({});
  });

  it("lets the expected file leave out lines", () => {
    expect(failures(adapter(), { ...EXPECTED, edges: EDGES.map(({ line: _, ...e }) => e) })).toEqual({});
  });

  it("reports missing and unexpected edges, counting repeats", () => {
    expect(failures(adapter({ edges: "all.slice(1)" }))["edges are the ones expected"]).toBe("missing: a.x:1 → b.x (import)");
    expect(failures(adapter(), { ...EXPECTED, edges: EDGES.slice(1) })["edges are the ones expected"]).toBe("unexpected: a.x:1 → b.x (import)");
  });

  it("catches an adapter that ignores --files", () => {
    expect(failures(adapter({ edges: "all" }))[SCOPED]).toContain("--files a.x: unexpected: b.x:1 → package stripe");
  });

  it("catches an adapter that crashes on a deleted file", () => {
    const f = failures(adapter({ before: "for (const file of files ?? []) readFileSync(file);" }));
    expect(Object.keys(f)).toEqual(["edges --files copes with a deleted file"]);
  });

  it.each([
    ["absolute", "/repo/b.x", "relative to --root"],
    ["starting with ./", "./b.x", "relative to --root"],
    ["with backslashes", "lib\\b.x", "relative to --root"],
    ["to build output that isn't there", "dist/b.js", "isn't a file"],
  ])("catches a path %s", (_, to, problem) => {
    expect(failures(adapter({ edges: `all.map((e) => (e.to ? { ...e, to: ${JSON.stringify(to)} } : e))` }))[PATHS]).toContain(problem);
  });

  it("catches a line past the end of the file, and a file type describe doesn't list", () => {
    expect(failures(adapter({ edges: "all.map((e) => ({ ...e, line: 99 }))" }))[PATHS]).toContain("the file has");
    expect(failures(adapter({ describe: { extensions: [".y"] } }))[PATHS]).toContain("none of the extensions");
  });

  it("catches output that changes between runs", () => {
    const before = 'const n = "ran"; if (command === "edges") { if (existsSync(n)) all.pop(); writeFileSync(n, ""); }';
    expect(failures(adapter({ before }))["edges are the same on every run"]).toContain("missing");
  });

  it("catches text mixed into stdout, a wrong contract version and an unknown command that succeeds", () => {
    expect(failures(adapter({ before: 'if (command === "edges") console.log("Analysing…");' }))["edges are the ones expected"]).toContain("only JSON");
    expect(failures(adapter({ describe: { contract: 2 } }))["describe matches the contract"]).toContain("$.contract");
    expect(failures(adapter({ fallback: "process.exit(0)" }))["an unknown command fails"]).toBeTruthy();
  });

  it("checks signatures, and asks for some when the adapter serves them", () => {
    const wrong = [{ ...EXPECTED.signatures[0], signatures: [{ ...SIGNATURES[0], arity: 2 }] }];
    expect(failures(adapter(), { ...EXPECTED, signatures: wrong })["signatures are the ones expected"]).toContain("expected charge/2");
    expect(failures(adapter(), { edges: EDGES })["signatures are the ones expected"]).toContain("has none to check");
    expect(failures(adapter({ describe: { commands: ["edges"] } }), { edges: EDGES })).toEqual({});
  });
});

describe("codemap-conformance", () => {
  const cli = fileURLToPath(new URL("../dist/conformance-cli.js", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });

  it("records what an adapter prints, then checks it, finding a relative command", () => {
    adapter();
    const file = join(dir, "expected.json");
    writeFileSync(file, JSON.stringify({ root: "sample", edges: [], signatures: [{ file: "b.x", symbol: "charge", signatures: [] }] }));
    const command = ["--", process.execPath, "./adapter.mjs"];
    expect(run("expected.json", ...command).status).toBe(1);
    expect(run("expected.json", "--update", ...command).status).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ root: "sample", ...EXPECTED });
    expect(run("expected.json", ...command)).toMatchObject({ status: 0, stdout: expect.stringContaining("conforms") });
  });

  it("exits 2 when it can't run", () => {
    expect(run("expected.json").status).toBe(2);
    expect(run("missing.json", "--", "x").status).toBe(2);
  });
});
