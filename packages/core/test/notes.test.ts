import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeBrief, changeExport, loadBriefInput } from "../src/brief.js";
import { loadConfig } from "../src/config.js";
import { createChange, editNote, updateChange } from "../src/edit.js";
import { loadMap } from "../src/map.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
let root: string;
const load = () => loadMap(root, loadConfig(root).mapRoot);
const file = () => readFileSync(join(root, "docs/arch/changes/refunds.md"), "utf8");
const notes = () => load().map.changes[0].notes;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-notes-"));
  cpSync(fixture, root, { recursive: true });
  createChange(root, { id: "refunds", title: "Refunds", source: "https://wiki.example.com/epics/refunds" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("change source", () => {
  it("records where the design came from, and can change or remove it", () => {
    expect(file()).toContain("title: Refunds\nsource: https://wiki.example.com/epics/refunds\n---");
    expect(load().map.changes[0].source).toBe("https://wiki.example.com/epics/refunds");
    updateChange(root, "refunds", { source: "openspec/changes/refunds/proposal.md" });
    expect(load().map.changes[0].source).toBe("openspec/changes/refunds/proposal.md");
    updateChange(root, "refunds", { source: "" });
    expect(load().map.changes[0].source).toBeUndefined();
  });
});

describe("change notes", () => {
  it("adds context, questions and review notes, with IDs made from the text", () => {
    const a = editNote(root, "refunds", { add: { kind: "context", text: "ChargeCustomer is locked and used by Orders", about: ["payments"] } });
    const b = editNote(root, "refunds", { add: { kind: "question", text: "Are partial refunds in scope?" } });
    const c = editNote(root, "refunds", { add: { kind: "review", text: "Orders calls Payments without a port", about: ["orders", "payments"] } });
    expect([a.id, b.id, c.id]).toEqual(["chargecustomer-is-locked-used", "are-partial-refunds-scope", "orders-calls-payments-without"]);
    expect(notes()).toEqual([
      { id: "chargecustomer-is-locked-used", kind: "context", text: "ChargeCustomer is locked and used by Orders", about: ["payments"] },
      { id: "are-partial-refunds-scope", kind: "question", text: "Are partial refunds in scope?" },
      { id: "orders-calls-payments-without", kind: "review", text: "Orders calls Payments without a port", about: ["orders", "payments"] },
    ]);
    expect(file()).toMatch(/source: .*\nnotes:\n  - id: chargecustomer-is-locked-used\n    kind: context\n    about: payments\n/);
    expect(load().findings.filter((f) => f.file.includes("changes/"))).toEqual([
      expect.objectContaining({ severity: "warning", message: expect.stringContaining("has no goals left") }),
    ]);
  });

  it("answers a question (which resolves it), resolves, reopens, removes and clears", () => {
    const q = editNote(root, "refunds", { add: { kind: "question", text: "Who starts a refund?" } }).id!;
    const r = editNote(root, "refunds", { add: { kind: "review", text: "Nothing handles partial refunds" } }).id!;
    editNote(root, "refunds", { answer: q, text: "Support, from the admin screen" });
    expect(notes()[0]).toMatchObject({ answer: "Support, from the admin screen", resolved: true });
    editNote(root, "refunds", { answer: q, text: "" });
    expect(notes()[0].answer).toBeUndefined();
    expect(notes()[0].resolved).toBeUndefined();
    expect(() => editNote(root, "refunds", { answer: r, text: "x" })).toThrow("isn't a question");
    editNote(root, "refunds", { resolve: r, resolved: true });
    expect(notes()[1].resolved).toBe(true);
    editNote(root, "refunds", { resolve: r, resolved: false });
    expect(notes()[1].resolved).toBeUndefined();
    editNote(root, "refunds", { clear: "review" });
    expect(notes().map((n) => n.kind)).toEqual(["question"]);
    editNote(root, "refunds", { remove: q });
    expect(notes()).toEqual([]);
    expect(file()).not.toContain("notes:");
    expect(() => editNote(root, "refunds", { remove: "nope" })).toThrow("no note nope");
  });

  it("reports bad notes and notes about unknown components", () => {
    const text = file().replace("---\n\n#", "notes:\n  - id: x\n    kind: idea\n    text: hi\n  - id: y\n    kind: context\n    about: nowhere\n    text: hi\n---\n\n#");
    writeFileSync(join(root, "docs/arch/changes/refunds.md"), text);
    const messages = load().findings.map((f) => `${f.severity}: ${f.message}`);
    expect(messages).toContain("error: note x: `kind` must be one of context, question, review");
    expect(messages).toContain("warning: note y in change refunds is about nowhere, which isn't a component");
  });

  it("shows notes in the brief, the JSON export and the change file", () => {
    const q = editNote(root, "refunds", { add: { kind: "question", text: "Who starts a refund?" } }).id!;
    editNote(root, "refunds", { add: { kind: "context", text: "Payments is marked as a dragon", about: ["payments"] } });
    editNote(root, "refunds", { answer: q, text: "Support" });
    const brief = changeBrief(loadBriefInput(root), "refunds");
    expect(brief).toContain("- Change `refunds` · defined in `docs/arch/changes/refunds.md` · from https://wiki.example.com/epics/refunds");
    expect(brief).toContain("## Notes\n\n**Questions**\n\n- [x] Who starts a refund?\n  - Answer: Support\n\n**Context**\n\n- [ ] Payments is marked as a dragon (`payments`)");
    const x = changeExport(loadBriefInput(root), "refunds");
    expect(x.source).toBe("https://wiki.example.com/epics/refunds");
    expect(x.notes.map((n) => n.kind)).toEqual(["question", "context"]);
    expect(file()).toContain("### Notes\n\n**Questions**\n\n- [x] Who starts a refund?");
  });

  it("manages notes through the CLI", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--repo", root], { encoding: "utf8" });
    const add = run("change", "note", "refunds", "add", "--kind", "question", "--text", "Partial refunds?", "--about", "payments,orders");
    expect(add.status).toBe(0);
    expect(add.stdout.trim()).toBe("partial-refunds");
    expect(notes()[0].about).toEqual(["payments", "orders"]);
    expect(run("change", "note", "refunds", "answer", "partial-refunds", "--text", "Out of scope").status).toBe(0);
    expect(notes()[0]).toMatchObject({ answer: "Out of scope", resolved: true });
    expect(run("change", "note", "refunds", "reopen", "partial-refunds").status).toBe(0);
    expect(notes()[0].resolved).toBeUndefined();
    expect(run("change", "note", "refunds", "add", "--kind", "idea", "--text", "x").stderr).toContain("kind is one of");
    expect(run("change", "set", "refunds", "--source", "openspec/changes/refunds").status).toBe(0);
    expect(load().map.changes[0].source).toBe("openspec/changes/refunds");
  });
});

describe("codemap open --change", () => {
  it("hands a running editor the change to show instead of starting another", () => {
    mkdirSync(join(root, ".codemap/pending"), { recursive: true });
    writeFileSync(join(root, ".codemap/pending/editor.json"), JSON.stringify({ pid: process.pid }));
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--repo", root], { encoding: "utf8" });
    const r = run("open", "--change", "refunds");
    expect(r.stdout).toContain("brought the editor forward");
    expect(JSON.parse(readFileSync(join(root, ".codemap/pending/focus.json"), "utf8"))).toEqual({ change: "refunds" });
    expect(run("open", "--change", "nope").stderr).toContain("no change nope. Changes: refunds");
    expect(existsSync(join(root, ".codemap/pending/editor.json"))).toBe(true);
  });
});
