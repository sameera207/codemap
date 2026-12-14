import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeBrief, changeExport, loadBriefInput } from "../src/brief.js";
import { loadConfig } from "../src/config.js";
import { designSnapshot, designSummary } from "../src/change.js";
import { connectComponents } from "../src/connect.js";
import { createChange, createComponent, editGoal, editNote, updateChange } from "../src/edit.js";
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

describe("waiting for the engineer's design", () => {
  const pending = (f: string) => join(root, ".codemap/pending", f);
  const until = async (test: () => boolean, ms = 10_000) => {
    const start = Date.now();
    while (!test()) {
      if (Date.now() - start > ms) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  /** Run `codemap open --change refunds --wait` against a fake editor process; resolves to its output. */
  const waitFor = (editorPid: number) => {
    mkdirSync(join(root, ".codemap/pending"), { recursive: true });
    writeFileSync(pending("editor.json"), JSON.stringify({ pid: editorPid }));
    const child = spawn(process.execPath, [cli, "open", "--change", "refunds", "--wait", "--repo", root], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    return { done: new Promise<{ code: number | null; out: string }>((r) => child.on("close", (code) => r({ code, out }))) };
  };

  it("summarises what the engineer changed in the design", () => {
    const q = editNote(root, "refunds", { add: { kind: "question", text: "Partial refunds?" } }).id!;
    editNote(root, "refunds", { add: { kind: "question", text: "Who starts a refund?" } });
    const before = designSnapshot(load().map, "refunds");
    createComponent(root, { id: "refunds", label: "Refunds", status: "planned", change: "refunds", goal: "Refund a cancelled order", covers: ["src/refunds/**"] });
    editGoal(root, "orders", { add: { id: "refund-on-cancel", text: "Start a refund on cancel", change: "refunds" } });
    connectComponents(root, { from: "orders", to: "refunds", goal: "refund-on-cancel", note: "asks for a refund" });
    editNote(root, "refunds", { answer: q, text: "Out of scope" });
    const text = designSummary("refunds", before, designSnapshot(load().map, "refunds"), "done");
    expect(text).toContain("Design of change refunds: the engineer clicked Done.");
    expect(text).toContain("Goals: 2\n  + refunds (new component): Refund a cancelled order\n  + orders#refund-on-cancel (goal): Start a refund on cancel");
    expect(text).toContain("Connections: 1\n  + Orders → Refunds: asks for a refund");
    expect(text).toContain("Answered:\n  Partial refunds? → Out of scope");
    expect(text).toContain("Still open:\n  ? Who starts a refund?");
    expect(text).toContain("Review it: codemap brief --change refunds");
    const same = designSnapshot(load().map, "refunds");
    expect(designSummary("refunds", same, same, "closed")).toContain("Nothing in the design changed");
  });

  it("waits until the engineer clicks Done, then prints the summary", async () => {
    const { done } = waitFor(process.pid);
    await until(() => existsSync(pending("waiting.json")));
    expect(JSON.parse(readFileSync(pending("waiting.json"), "utf8"))).toMatchObject({ change: "refunds", pid: expect.any(Number) });
    expect(JSON.parse(readFileSync(pending("focus.json"), "utf8"))).toEqual({ change: "refunds" });
    editGoal(root, "orders", { add: { id: "refund-on-cancel", text: "Start a refund on cancel", change: "refunds" } });
    writeFileSync(pending("done.json"), JSON.stringify({ change: "refunds" }));
    const r = await done;
    expect(r.code).toBe(0);
    expect(r.out).toContain("the engineer clicked Done");
    expect(r.out).toContain("+ orders#refund-on-cancel (goal)");
    expect(existsSync(pending("waiting.json"))).toBe(false);
    expect(existsSync(pending("done.json"))).toBe(false);
  });

  it("ends the wait when the editor closes", async () => {
    const editor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
    const { done } = waitFor(editor.pid!);
    await until(() => existsSync(pending("waiting.json")));
    await new Promise((r) => setTimeout(r, 700));
    editor.kill();
    const r = await done;
    expect(r.code).toBe(0);
    expect(r.out).toContain("the engineer closed the editor");
    expect(r.out).toContain("Nothing in the design changed");
  });

  it("keeps the round if the wait is stopped, so `change summary` can report it after Done", async () => {
    const child = spawn(process.execPath, [cli, "open", "--change", "refunds", "--wait", "--repo", root], { stdio: "ignore" });
    mkdirSync(join(root, ".codemap/pending"), { recursive: true });
    writeFileSync(pending("editor.json"), JSON.stringify({ pid: process.pid }));
    await until(() => existsSync(pending("waiting.json")));
    const exited = new Promise((r) => child.on("close", r));
    child.kill("SIGTERM"); // what a timeout does
    await exited;
    const waiting = JSON.parse(readFileSync(pending("waiting.json"), "utf8"));
    expect(waiting).toMatchObject({ change: "refunds", pid: child.pid, before: { goals: [], lines: [] } });
    // The engineer finishes, clicks Done, and types "continue".
    editGoal(root, "orders", { add: { id: "refund-on-cancel", text: "Start a refund on cancel", change: "refunds" } });
    writeFileSync(pending("done.json"), JSON.stringify({ change: "refunds" }));
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--repo", root], { encoding: "utf8" });
    const r = run("change", "summary", "refunds");
    expect(r.stdout).toContain("Design of change refunds: the engineer clicked Done.");
    expect(r.stdout).toContain("+ orders#refund-on-cancel (goal)");
    expect(existsSync(pending("waiting.json"))).toBe(false);
    expect(existsSync(pending("done.json"))).toBe(false);
    expect(run("change", "summary", "refunds").stdout).toContain("No wait for change refunds on record");
  });

  it("reports a stopped round when they continue without clicking Done", () => {
    mkdirSync(join(root, ".codemap/pending"), { recursive: true });
    writeFileSync(pending("waiting.json"), JSON.stringify({ change: "refunds", pid: 999999, before: designSnapshot(load().map, "refunds") }));
    const r = spawnSync(process.execPath, [cli, "change", "summary", "refunds", "--repo", root], { encoding: "utf8" });
    expect(r.stdout).toContain("the engineer asked to continue (the wait had stopped)");
  });

  it("needs a change to wait for", () => {
    const r = spawnSync(process.execPath, [cli, "open", "--wait", "--repo", root], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--wait needs --change <id> or --describe <component>");
  });
});
