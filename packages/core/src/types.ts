/** Box kinds decide what a port means and which soundings run (SPEC §3, D10). */
export const BOX_KINDS = ["component", "http_api", "database", "queue", "external", "library", "job"] as const;
export type BoxKind = (typeof BOX_KINDS)[number];

/** A field in a port operation: a language-neutral type (SPEC §5.3). */
export interface PortField {
  /** `string`, `int`, `float`, `bool`, `datetime`, `enum`, `list<T>`, `map<T>` or a named type. */
  type: string;
  optional?: boolean;
  enum?: string[];
}

export interface Operation {
  name: string;
  input: Record<string, PortField>;
  output: Record<string, PortField>;
  errors: string[];
}

/** A port: a typed interface owned by a box (D8). */
export interface Port {
  name: string;
  /** ID of the owning box. */
  box: string;
  direction: "inbound" | "outbound";
  version?: string;
  /** Language → symbol implementing the port, e.g. `{ node: "packages/core/src/index.ts" }`. */
  implementedBy: Record<string, string>;
  operations: Operation[];
  types: Record<string, Record<string, PortField>>;
  /** Repo-relative path of the port file. */
  file: string;
}

/** A rhumb line: a declared dependency from one box to another box's port. */
export interface RhumbLine {
  from: string;
  to: string;
  /** Name of the port on `to` the dependency goes through. */
  via?: string;
  /** What the connection means, e.g. "Orders asks Billing to invoice a paid order". */
  note?: string;
}

/** A box on the chart: a region of code mapped to files or globs. */
export interface Box {
  /** Folder path under the chart root, e.g. `orders/fulfilment`. */
  id: string;
  label: string;
  /** One-line summary of what the box is for, shown on the canvas. */
  description?: string;
  /** `planned`: agreed in the chart but not built yet; `goal` says what to build. */
  status?: "planned";
  /** Free-text brief for building a planned box: what it does, what it offers and uses. */
  goal?: string;
  kind: BoxKind;
  /** Globs, single files and `!negations`, relative to the repo root. */
  covers: string[];
  ports: Port[];
  lines: RhumbLine[];
  dragons: boolean;
  /** ID of the nearest ancestor box, if any. */
  parent?: string;
  /** Repo-relative path of the box file. */
  file: string;
  /** Kind-specific fields (SPEC §5.2), e.g. `packages` and `adapter` for `external`. */
  extra: Record<string, unknown>;
}

export interface Chart {
  /** Chart root relative to the repo root, e.g. `docs/arch`. */
  chartRoot: string;
  /** Repo-relative path of `system.md`, if present. */
  systemFile?: string;
  systemLabel: string;
  boxes: Box[];
  lines: RhumbLine[];
  ports: Port[];
}

export type Severity = "error" | "warning";

export type CheckId =
  | "parse"
  | "chart"
  | "boundary"
  | "library"
  | "external"
  | "uncharted"
  | "overlap"
  | "stale-cover"
  | "mermaid"
  | "pilot"
  | "skipped";

/** One soundings result. */
export interface Finding {
  check: CheckId;
  severity: Severity;
  message: string;
  file?: string;
  line?: number;
  /** Box the finding is about (the source box for reference checks). */
  box?: string;
  /** Target box, for reference checks. */
  target?: string;
}

export interface PilotRef {
  name: string;
  /** Semver range, for pilots resolved from the cache. */
  range?: string;
  /** Explicit command, relative paths resolved against the repo root. */
  command?: string[];
}

export interface Config {
  chartRoot: string;
  pilots: PilotRef[];
  strict: boolean;
  /** Globs of files that should be charted; others are never reported uncharted. */
  include: string[];
  /** Globs excluded from charting entirely. */
  exclude: string[];
}
