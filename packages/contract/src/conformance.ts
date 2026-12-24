/**
 * The conformance suite: runs an adapter the way core does, on a sample project in its language, and checks what it
 * prints. Any adapter's CI can run it (`codemap-conformance`), whatever the adapter is written in.
 *
 * Two kinds of check: the exact edges and signatures expected for the sample, so a new version of the tool an adapter
 * wraps can't change its output unnoticed; and rules every adapter has to follow on any project.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { validateDescribe, validateEdges, validateSignatures, type DescribeOutput, type Edge, type Signature } from "./index.js";

/** What an adapter should print for a sample project. */
export interface Expected {
  /** The sample project, relative to the expected file. */
  root: string;
  /** Every edge in the sample, in any order. An edge without a `line` matches one on any line. */
  edges: Edge[];
  /** Symbols to look up, for an adapter that serves `signatures`. */
  signatures?: { file: string; symbol: string; signatures: Signature[] }[];
}

export interface ConformanceResult {
  name: string;
  /** What's wrong, one line each; empty when it passes. */
  problems: string[];
}

const TIMEOUT_MS = 120_000;
const MAX_SCOPED = 20;
/** Not a path any sample has: a deleted file, which `codemap check --changed` passes like any other. */
const DELETED = "codemap-conformance-deleted-file";

type Run = { status: number | null; stdout: string; stderr: string };

function run(command: string[], args: string[], cwd: string): Run {
  const r = spawnSync(command[0], [...command.slice(1), ...args], { cwd, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new Error(`couldn't run ${command.join(" ")}: ${r.error.message}`);
  return r;
}

function json(command: string[], args: string[], cwd: string): unknown {
  const r = run(command, args, cwd);
  if (r.status !== 0) throw new Error(`${args[0]} exited with ${r.status}: ${r.stderr.trim().split("\n").slice(-3).join(" ")}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`${args[0]} has to print only JSON on stdout (diagnostics go to stderr); it printed: ${r.stdout.trim().slice(0, 200) || "nothing"}`);
  }
}

const target = (e: Edge) => (e.kind === "package" ? `package ${e.package}` : e.to);
const show = (e: Edge) => `${e.from}${e.line ? `:${e.line}` : ""} → ${target(e)} (${e.kind})`;

/** Edges in one list and not the other, counting repeats. */
function compareEdges(actual: Edge[], expected: Edge[]): string[] {
  const left = [...actual];
  const missing: Edge[] = [];
  // Edges that name a line first, so one without a line doesn't take theirs.
  for (const want of [...expected].sort((a, b) => Number(!a.line) - Number(!b.line))) {
    const i = left.findIndex((e) => e.from === want.from && target(e) === target(want) && e.kind === want.kind && (!want.line || e.line === want.line));
    if (i < 0) missing.push(want);
    else left.splice(i, 1);
  }
  return [...missing.map((e) => `missing: ${show(e)}`), ...left.map((e) => `unexpected: ${show(e)}`)];
}

function pathProblems(root: string, edges: Edge[], describe: DescribeOutput): string[] {
  const problems = new Set<string>();
  const lineCount = new Map<string, number>();
  const checkPath = (path: string, field: string) => {
    if (/^([a-zA-Z]:|\/)/.test(path) || path.includes("\\") || path.split("/").some((p) => p === "." || p === "..")) {
      problems.add(`${field} "${path}" has to be relative to --root, with forward slashes and no ./ or ../`);
    } else if (!existsSync(join(root, path)) || !statSync(join(root, path)).isFile()) {
      problems.add(`${field} "${path}" isn't a file in the project`);
    } else return true;
    return false;
  };
  for (const e of edges) {
    if (e.kind !== "package") checkPath(e.to!, "to");
    if (!checkPath(e.from, "from")) continue;
    if (describe.extensions && !describe.extensions.some((x) => e.from.endsWith(x))) {
      problems.add(`from "${e.from}" has none of the extensions in describe, so checks of changed files would leave it out`);
    }
    if (!lineCount.has(e.from)) lineCount.set(e.from, readFileSync(join(root, e.from), "utf8").split("\n").length);
    if (e.line && e.line > lineCount.get(e.from)!) problems.add(`${show(e)}: the file has ${lineCount.get(e.from)} lines`);
  }
  return [...problems];
}

/** Runs the suite. `command` is the adapter's command line; `root` the sample project. */
export function runConformance(command: string[], root: string, expected: Omit<Expected, "root">): ConformanceResult[] {
  const results: ConformanceResult[] = [];
  const check = (name: string, fn: () => string[]) => {
    try {
      results.push({ name, problems: fn() });
    } catch (e) {
      results.push({ name, problems: [(e as Error).message] });
    }
  };
  const edgesOf = (files?: string[]) => validateEdges(json(command, ["edges", "--root", root, ...(files ? ["--files", ...files] : [])], root));

  let describe: DescribeOutput | undefined;
  check("describe matches the contract", () => {
    describe = validateDescribe(json(command, ["describe"], root));
    return [];
  });
  check("an unknown command fails", () => (run(command, ["codemap-no-such-command"], root).status === 0 ? ["it exited with 0"] : []));
  if (!describe) return results;
  const described = describe;

  if (described.commands.includes("edges")) {
    let edges: Edge[] | undefined;
    check("edges are the ones expected", () => compareEdges((edges = edgesOf()), expected.edges));
    if (edges) {
      const all = edges;
      check("edges name real files, relative to the root", () => pathProblems(root, all, described));
      check("edges are the same on every run", () => compareEdges(edgesOf(), all));
      check("edges --files gives exactly those files' edges", () =>
        [...new Set(all.map((e) => e.from))].slice(0, MAX_SCOPED).flatMap((f) => compareEdges(edgesOf([f]), all.filter((e) => e.from === f)).map((p) => `--files ${f}: ${p}`)),
      );
      check("edges --files copes with a deleted file", () => {
        const file = DELETED + (described.extensions?.[0] ?? "");
        const from = all[0]?.from;
        return compareEdges(edgesOf(from ? [file, from] : [file]), all.filter((e) => e.from === from));
      });
    }
  }

  if (described.commands.includes("signatures")) {
    check("signatures are the ones expected", () => {
      if (!expected.signatures?.length) return ["describe lists `signatures`, but the expected file has none to check"];
      return expected.signatures.flatMap(({ file, symbol, signatures }) => {
        const got = validateSignatures(json(command, ["signatures", "--root", root, "--file", file, "--symbol", symbol], root));
        const text = (s: Signature) => `${s.name}/${s.arity}(${s.params.map((p) => `${p.kind} ${p.name}`).join(", ")})`;
        const want = signatures.map(text).sort().join("; ");
        const have = got.map(text).sort().join("; ");
        return want === have ? [] : [`${symbol} in ${file}: expected ${want || "none"}; got ${have || "none"}`];
      });
    });
  }
  return results;
}

export function readExpected(file: string): { root: string; expected: Expected } {
  const expected = JSON.parse(readFileSync(file, "utf8")) as Expected;
  if (typeof expected.root !== "string" || !Array.isArray(expected.edges)) throw new Error(`${file} needs "root" (the sample project) and "edges"`);
  const root = resolve(dirname(file), expected.root);
  if (!existsSync(root)) throw new Error(`${file}: there's no sample project at ${root}`);
  return { root, expected };
}

/** Rewrites the expected edges and signatures from what the adapter prints now, for review in the diff. */
export function updateExpected(command: string[], file: string): void {
  const { root, expected } = readExpected(file);
  const { commands } = validateDescribe(json(command, ["describe"], root));
  const edges = commands.includes("edges") ? validateEdges(json(command, ["edges", "--root", root], root)) : [];
  edges.sort((a, b) => a.from.localeCompare(b.from) || (a.line ?? 0) - (b.line ?? 0) || show(a).localeCompare(show(b)));
  const signatures = expected.signatures?.map((s) => ({
    ...s,
    signatures: validateSignatures(json(command, ["signatures", "--root", root, "--file", s.file, "--symbol", s.symbol], root)),
  }));
  const list = (items: unknown[]) => (items.length ? `[\n${items.map((i) => `    ${JSON.stringify(i)}`).join(",\n")}\n  ]` : "[]");
  const fields = [`  "root": ${JSON.stringify(expected.root)}`, `  "edges": ${list(edges)}`, ...(signatures ? [`  "signatures": ${list(signatures)}`] : [])];
  writeFileSync(file, `{\n${fields.join(",\n")}\n}\n`);
}
