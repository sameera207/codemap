/**
 * The adapter contract: what a language adapter prints on stdout for each command.
 *
 * Adapters are executables in any language, so the JSON schemas in `schemas/` are the
 * normative definition. The types and validators here mirror them for TypeScript callers.
 */

/** Contract version that adapters declare support for. */
export const CONTRACT_VERSION = 1;

export const ADAPTER_COMMANDS = ["edges", "signatures", "routes", "tables", "messages"] as const;
export type AdapterCommand = (typeof ADAPTER_COMMANDS)[number];

/** `describe`: what the adapter is and which commands it serves. */
export interface DescribeOutput {
  contract: number;
  language: string;
  version?: string;
  /** File extensions the adapter parses, e.g. [".ts", ".tsx"]. */
  extensions?: string[];
  /**
   * True when the adapter reads compiled output (class files, assemblies), so its answers are only as fresh as
   * the last build. Core leaves it out of checks made straight after an edit.
   */
  needsBuild?: boolean;
  commands: AdapterCommand[];
}

export type EdgeKind =
  | "import"
  | "type-import"
  | "dynamic-import"
  | "require"
  | "export"
  | "constant"
  | "package";

/**
 * `edges`: one reference from a file to another file (or to an external package).
 * Paths are relative to `--root`, using forward slashes.
 */
export interface Edge {
  from: string;
  /** Target file. Absent for references to external packages. */
  to?: string;
  /** External package name, for `kind: "package"`. */
  package?: string;
  kind: EdgeKind;
  /** Line in `from`. Absent (or 0) when the tool the adapter wraps doesn't report one. */
  line?: number;
  /** True when the adapter could not resolve the reference statically. */
  dynamic?: boolean;
}

export type ParamKind = "req" | "opt" | "rest" | "keyreq" | "key" | "keyrest" | "block";

/** `signatures`: the callable surface of a symbol. */
export interface Signature {
  name: string;
  params: { name: string; kind: ParamKind }[];
  arity: number;
}

export class ContractError extends Error {
  constructor(
    readonly command: string,
    readonly path: string,
    message: string,
  ) {
    super(`${command}: ${path}: ${message}`);
  }
}

type Json = unknown;

function isObject(v: Json): v is Record<string, Json> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function expect(cond: boolean, command: string, path: string, message: string): asserts cond {
  if (!cond) throw new ContractError(command, path, message);
}

const EDGE_KINDS: EdgeKind[] = [
  "import",
  "type-import",
  "dynamic-import",
  "require",
  "export",
  "constant",
  "package",
];
const PARAM_KINDS: ParamKind[] = ["req", "opt", "rest", "keyreq", "key", "keyrest", "block"];

export function validateDescribe(v: Json): DescribeOutput {
  const c = "describe";
  expect(isObject(v), c, "$", "expected an object");
  expect(v.contract === CONTRACT_VERSION, c, "$.contract", `expected ${CONTRACT_VERSION}`);
  expect(typeof v.language === "string" && v.language.length > 0, c, "$.language", "expected a string");
  expect(Array.isArray(v.commands), c, "$.commands", "expected an array");
  v.commands.forEach((cmd, i) =>
    expect(
      (ADAPTER_COMMANDS as readonly Json[]).includes(cmd),
      c,
      `$.commands[${i}]`,
      `unknown command ${JSON.stringify(cmd)}`,
    ),
  );
  if (v.extensions !== undefined) {
    expect(
      Array.isArray(v.extensions) && v.extensions.every((e) => typeof e === "string"),
      c,
      "$.extensions",
      "expected an array of strings",
    );
  }
  expect(v.needsBuild === undefined || typeof v.needsBuild === "boolean", c, "$.needsBuild", "expected a boolean");
  return v as unknown as DescribeOutput;
}

export function validateEdges(v: Json): Edge[] {
  const c = "edges";
  expect(Array.isArray(v), c, "$", "expected an array");
  v.forEach((e, i) => {
    const p = `$[${i}]`;
    expect(isObject(e), c, p, "expected an object");
    expect(typeof e.from === "string", c, `${p}.from`, "expected a string");
    expect(EDGE_KINDS.includes(e.kind as EdgeKind), c, `${p}.kind`, `unknown kind ${JSON.stringify(e.kind)}`);
    expect(e.line === undefined || (Number.isInteger(e.line) && (e.line as number) >= 0), c, `${p}.line`, "expected a non-negative integer, or nothing");
    if (e.kind === "package") {
      expect(typeof e.package === "string", c, `${p}.package`, "expected a string for kind package");
    } else {
      expect(typeof e.to === "string", c, `${p}.to`, "expected a string");
    }
  });
  return v as Edge[];
}

export function validateSignatures(v: Json): Signature[] {
  const c = "signatures";
  expect(Array.isArray(v), c, "$", "expected an array");
  v.forEach((s, i) => {
    const p = `$[${i}]`;
    expect(isObject(s), c, p, "expected an object");
    expect(typeof s.name === "string", c, `${p}.name`, "expected a string");
    expect(Number.isInteger(s.arity), c, `${p}.arity`, "expected an integer");
    expect(Array.isArray(s.params), c, `${p}.params`, "expected an array");
    s.params.forEach((param, j) => {
      expect(isObject(param), c, `${p}.params[${j}]`, "expected an object");
      expect(typeof param.name === "string", c, `${p}.params[${j}].name`, "expected a string");
      expect(PARAM_KINDS.includes(param.kind as ParamKind), c, `${p}.params[${j}].kind`, "unknown param kind");
    });
  });
  return v as Signature[];
}
