import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyze } from "../src/index.js";

/** A repo with two components and no line between them, checked by an adapter that prints fixed JSON. */
let root: string;

function write(file: string, text: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

function adapter(describe: object, edges: object[]): void {
  write("adapter.mjs", `console.log(process.argv[2] === "describe" ? ${JSON.stringify(JSON.stringify(describe))} : ${JSON.stringify(JSON.stringify(edges))});\n`);
}

const component = (id: string) => `---\ncodemap: 1\nid: ${id}\nlabel: ${id}\nkind: module\ncovers:\n  - "src/${id}/**"\n---\n\n# ${id}\n`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-adapters-"));
  write(".codemap/config.yaml", 'codemap: 1\nmap_root: docs/arch\nadapters:\n  - { name: fake, command: "./adapter.mjs" }\ninclude:\n  - "src/**"\n');
  for (const id of ["orders", "billing"]) {
    write(`docs/arch/${id}/${id}.md`, component(id));
    write(`src/${id}/main.x`, "");
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const DESCRIBE = { contract: 1, language: "x", extensions: [".x"], commands: ["edges"] };
const EDGE = { from: "src/orders/main.x", to: "src/billing/main.x", kind: "import" };

describe("adapters wrapping other tools", () => {
  it.each([{ ...EDGE }, { ...EDGE, line: 0 }])("names only the file when there's no line: %o", async (edge) => {
    adapter(DESCRIBE, [edge]);
    const [f] = (await analyze(root)).findings.filter((x) => x.check === "boundary");
    expect(f.message).toBe("src/orders/main.x references src/billing/main.x, but there is no line orders → billing");
    expect(f.line).toBeUndefined();
  });

  it("leaves out an adapter that needs a build while code is being edited, and says so", async () => {
    adapter({ ...DESCRIBE, needsBuild: true }, [{ ...EDGE, line: 4 }]);
    const files = ["src/orders/main.x"];
    const editing = await analyze(root, { files, unbuilt: true, strict: true });
    expect(editing.findings.filter((f) => f.check === "boundary")).toEqual([]);
    expect(editing.findings.filter((f) => f.check === "skipped")).toMatchObject([{ severity: "warning", message: expect.stringContaining("compiled code") }]);

    const built = await analyze(root, { files });
    expect(built.findings.filter((f) => f.check === "boundary")).toHaveLength(1);
    expect(built.findings.filter((f) => f.check === "skipped")).toEqual([]);
  });

  it("still checks edits with an adapter that reads source", async () => {
    adapter(DESCRIBE, [{ ...EDGE, line: 4 }]);
    const a = await analyze(root, { files: ["src/orders/main.x"], unbuilt: true });
    expect(a.findings.filter((f) => f.check === "boundary")).toMatchObject([{ line: 4 }]);
  });
});
