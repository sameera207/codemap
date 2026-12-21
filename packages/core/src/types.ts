/** Component kinds decide what a port means and which check run (SPEC §3, D10). */
export const COMPONENT_KINDS = ["module", "http_api", "database", "queue", "external", "library", "job"] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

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

/** A port: a typed interface owned by a component (D8). */
export interface Port {
  name: string;
  /** ID of the owning component. */
  component: string;
  direction: "inbound" | "outbound";
  version?: string;
  /** Language → symbol implementing the port, e.g. `{ node: "packages/core/src/index.ts" }`. */
  implementedBy: Record<string, string>;
  operations: Operation[];
  types: Record<string, Record<string, PortField>>;
  /** Repo-relative path of the port file. */
  file: string;
}

/** A line: a declared dependency from one component to another component's port. */
export interface Line {
  from: string;
  to: string;
  /** Name of the port on `to` the dependency goes through. */
  via?: string;
  /** What the connection means, e.g. "Orders asks Billing to invoice a paid order". */
  note?: string;
  /** The open goal on `from` this line is planned for: drawn now, built with that goal. */
  goal?: string;
  /**
   * The open goal on `from` that removes this line: it works today, and goes once the goal is built (the code no
   * longer references `to`). Only on a line with no `goal`.
   */
  remove?: string;
}

/**
 * An open goal: an agreed change to a component (a new port, line, nested component or a change in where
 * code goes) that isn't built yet. Removed from the map once it's built; git keeps the record.
 */
export interface Goal {
  /** Short slug, unique within the component, e.g. `png-export`; referenced as `<component>#<id>`. */
  id: string;
  /** What to build, in the user's words. */
  text: string;
  /** The change (a design spanning components) this goal is part of. */
  change?: string;
}

/**
 * A change: a design that spans components, agreed before it's built. Its goals are the open goals
 * and planned components tagged with its ID. It records architecture only: how the work is sliced and
 * ordered is up to the planner. Lives in `<mapRoot>/changes/<id>.md` while it's being designed and built,
 * and is deleted once its last goal is built.
 */
/**
 * What a change note is: `context` (a fact or constraint from the map the design has to respect),
 * `question` (something the spec leaves open, for the engineer to answer), or `review` (Claude's
 * review of the engineer's design: a gap against the spec or a problem against the map).
 */
export type ChangeNoteKind = "context" | "question" | "review";
export const CHANGE_NOTE_KINDS: readonly ChangeNoteKind[] = ["context", "question", "review"];

/**
 * A note on a change, written while it's designed so the engineer sees it in the editor: facts and
 * questions before they design, review notes after. Notes never propose a design.
 */
export interface ChangeNote {
  /** Unique within the change, made from the text: lowercase words joined by hyphens. */
  id: string;
  kind: ChangeNoteKind;
  text: string;
  /** Components it's about (IDs); the editor lights them up. */
  about?: string[];
  /** For a question: the engineer's answer. */
  answer?: string;
  /** Dealt with: answered, accepted, fixed or dismissed. */
  resolved?: boolean;
}

export interface ChangeRepo {
  /** A codebase this repo's system.md declares. */
  codebase: string;
  /** The pull request (or merge request) for that repo's part, once there is one. */
  pr?: string;
  /** That repo's part goes first: it provides what this repo's part uses. */
  first?: boolean;
}

export interface Change {
  id: string;
  title: string;
  /** Where the design came from: a spec, epic or proposal (URL or repo path). */
  source?: string;
  /** Context, questions and review notes, in the order they were added. */
  notes: ChangeNote[];
  /** The design, free-form markdown (problem, decisions, out of scope, anything another workflow adds), without the title and generated block. */
  body: string;
  /**
   * The other repos this change spans (docs/specs/multi-repo.md §8): each has its own change file with its own
   * goals, in its own repo. `first`: that repo's part goes before this one's (it provides a port this one uses).
   */
  repos?: ChangeRepo[];
  /** Repo-relative path of the change file. */
  file: string;
}

/** A component on the map: a region of code mapped to files or globs. */
export interface Component {
  /** Folder path under the map root, e.g. `orders/fulfilment`. */
  id: string;
  label: string;
  /** One-line summary of what the component is for, shown on the canvas. */
  description?: string;
  /** `planned`: agreed in the map but not built yet; `goal` says what to build. */
  status?: "planned";
  /** Free-text brief for building a planned component: what it does, what it offers and uses. */
  goal?: string;
  /** Open goals: agreed changes to this component, not built yet. */
  goals?: Goal[];
  /** For a planned component: the change it's part of. */
  change?: string;
  kind: ComponentKind;
  /** Globs, single files and `!negations`, relative to the repo root. */
  covers: string[];
  ports: Port[];
  lines: Line[];
  dragons: boolean;
  /** ID of the nearest ancestor component, if any. */
  parent?: string;
  /** Repo-relative path of the component file. */
  file: string;
  /** Kind-specific fields (SPEC §5.2), e.g. `packages` and `adapter` for `external`. */
  extra: Record<string, unknown>;
  /**
   * ID of the codebase the component's code lives in (SPEC §5.1.2). Nested components inherit their parent's.
   * Undefined means the repo the map lives in.
   */
  codebase?: string;
  /**
   * `container: true`: a virtual container, a boundary carved inside a codebase and drawn at L2 (C4 levels spec).
   * Top-level `module` components only; its nested components are the L3 components inside it.
   */
  container?: true;
  /**
   * Set on a component that comes from another repo's own map, joined into this view by a workspace
   * (docs/specs/multi-repo.md §4). Its ID is `<codebase>:<id in its repo>`. Read-only here, except a planned
   * codebase's components, which live in the workspace until the repo exists.
   */
  foreign?: ForeignInfo;
}

export interface ForeignInfo {
  /** The codebase ID it's shown under in this map. */
  codebase: string;
  /** Its ID in its own repo's map. */
  id: string;
  /** Folder its map is read from: a checkout, the fetched cache, or the workspace's `planned/<id>`. */
  root: string;
  /** Which version is shown, e.g. `local · main`, `remote · main`, `planned`. */
  version: string;
  /** True for a planned codebase's component, kept in the workspace. */
  planned?: boolean;
}

/** Workspace facts about a codebase shown in this view (docs/specs/multi-repo.md). */
export interface CodebaseWorkspaceInfo {
  /** The repo's ID in the workspace. */
  repoId: string;
  status: "planned" | "checked-out" | "no-map" | "not-found" | "fetched" | "remote-only";
  /** Which version is shown, e.g. `local · feat/x`, `remote · main`. */
  version?: string;
  fetchedAt?: number;
  mine?: boolean;
  /** Where its map is read from, when it's readable. */
  root?: string;
  /** Not declared in this repo's system.md: only in the workspace. */
  viewOnly?: boolean;
}

/** A codebase (repo) that components can live in; declared in `system.md` (SPEC §5.1.2). */
export interface Codebase {
  /** Short ID that components refer to, e.g. `billing`. */
  id: string;
  /** Display name, e.g. `Billing service`. */
  name: string;
  /** Git URL, shared with everyone who uses the map. */
  repo?: string;
  /** Where it's checked out on this machine, as written in `.codemap/local.yaml`. */
  localPath?: string;
  /** `localPath` resolved against the repo root. */
  resolvedPath?: string;
  /** Whether `resolvedPath` exists on this machine. */
  found?: boolean;
  /** Whether that checkout has a Codemap map of its own (a `.codemap/` folder). */
  hasMap?: boolean;
  /** True when this is the repo the map lives in: its components are checked like any other. */
  home: boolean;
  /** Set when a workspace shows this codebase (docs/specs/multi-repo.md). */
  workspace?: CodebaseWorkspaceInfo;
}

export interface CodeMap {
  /** Map root relative to the repo root, e.g. `docs/arch`. */
  mapRoot: string;
  /** Repo-relative path of `system.md`, if present. */
  systemFile?: string;
  systemLabel: string;
  /** Codebases declared in `system.md`; components without one live in this repo. */
  codebases: Codebase[];
  components: Component[];
  lines: Line[];
  ports: Port[];
  /** Changes being designed or built (`<mapRoot>/changes/*.md`). */
  changes: Change[];
}

export type Severity = "error" | "warning";

export type CheckId =
  | "parse"
  | "map"
  | "boundary"
  | "library"
  | "external"
  | "unmapped"
  | "overlap"
  | "stale-cover"
  | "mermaid"
  | "adapter"
  | "skipped"
  | "container-ungrouped"
  | "nesting"
  | "cross-repo";

/** One check result. */
export interface Finding {
  check: CheckId;
  severity: Severity;
  message: string;
  file?: string;
  line?: number;
  /** Component the finding is about (the source component for reference checks). */
  component?: string;
  /** Target component, for reference checks. */
  target?: string;
  /** For a reference that crosses a container boundary: the containers it goes from and to. */
  fromContainer?: string;
  toContainer?: string;
}

export interface AdapterRef {
  name: string;
  /** Semver range, for adapters resolved from the cache. */
  range?: string;
  /** Explicit command, relative paths resolved against the repo root. */
  command?: string[];
}

export interface Config {
  mapRoot: string;
  adapters: AdapterRef[];
  strict: boolean;
  /** Globs of files that should be mapped; others are never reported unmapped. */
  include: string[];
  /** Globs excluded from mapping entirely. */
  exclude: string[];
  /** How to open code (L4): `code`, `cursor`, `zed`, or a command with `{files}`. Unset: `$VISUAL`, `$EDITOR`, the OS default. */
  editor?: string;
  /** Checks that are off by default and switched on in `checks:` (e.g. `container-ungrouped: true`). */
  checks: Partial<Record<OptionalCheck, boolean>>;
}

/** Checks a team switches on in `.codemap/config.yaml` under `checks:`. */
export const OPTIONAL_CHECKS = ["container-ungrouped"] as const;
export type OptionalCheck = (typeof OPTIONAL_CHECKS)[number];
