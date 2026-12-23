import type { Analysis, ComponentKind, LinkResult, MovePlan, MoveResult, OwnershipGuess, PrStatus, RegisteredWorkspace, WorkspaceRepoSpec, Layout, Position, SavedView, Size, CodebaseSpec, ComponentStructure, CoverPreview, DeletePlan, NestedChoice, GroupingResult, GroupSpec, LineRef, NoteEdit, RemovalGoal } from "@codemap/core";

/** Everything the renderer needs to draw one repo; sent from main on every check run. */
export interface EditorState {
  root: string;
  analysis?: Analysis;
  /** Per component: each `covers` entry and how many repo files it matches (live match count). */
  coverStats: Record<string, { glob: string; count: number }[]>;
  /** Saved positions per view, from `.codemap/layout.json`. */
  layout: Layout;
  /** The view last open on this machine (`.codemap/view.json`), read when the map opens. */
  savedView?: SavedView;
  ranAt: number;
  running: boolean;
  /** The editor's version, shown in the bottom bar. */
  version: string;
  error?: string;
  /** What to show, asked for by `codemap open [--change <id>]`; `at` tells a new request from an old one. */
  /** What `codemap open` asked to show: a change, a container or component, or the file Claude changed last. */
  focus?: { change?: string; select?: string; file?: string; level?: 2; at: number };
  /**
   * The change a Claude session is waiting on (`codemap open --change <id> --wait`): show Done for it.
   * `stalled`: the wait has stopped (e.g. timed out), so after Done the engineer types "continue" in Claude Code.
   */
  waiting?: { change: string; stalled: boolean };
  /**
   * A component to describe as nested components (`codemap open --describe <component>`), with Claude's proposal if
   * it sent one. `waiting`: a Claude session waits for it to be written or dismissed; `stalled`: that wait has stopped.
   * `at` tells a new request from an old one.
   */
  describe?: { component: string; groups?: GroupSpec[]; description?: string; waiting: boolean; stalled: boolean; at: number };
  /** Files written, created or deleted while the map was open (by Claude or anyone), newest first. */
  changes?: FileChange[];
  /** The workspace folder this repo is shown in, if any; `analysis.workspace` has what it holds. */
  workspace?: string;
}

/** One file in the Live changes list. */
export interface FileChange {
  file: string;
  kind: "new" | "edited" | "deleted";
  /** When the watcher last saw it change (ms since epoch). */
  at: number;
  /** The deepest component that owns it. */
  component?: string;
  /** For a file no component owns: no component covers it, or it's part of the map itself. */
  place?: "unmapped" | "map";
}

/**
 * A nested component in the Describe dialog: its files, or (while they're as proposed) the proposal's covers.
 * `id` is `<parent>/<name>`.
 */
export interface DescribeGroup {
  id: string;
  label: string;
  description?: string;
  files?: string[];
  covers?: string[];
}

export interface ComponentEdit {
  label?: string;
  description?: string;
  covers?: string[];
  goal?: string;
  /** `planned`, or null to mark the component built. */
  status?: "planned" | null;
  /** Codebase ID for a top-level component, or null for this repo. */
  codebase?: string | null;
  /** For a planned component: the change it's part of, or null to take it out. */
  change?: string | null;
  /** False makes a virtual container a plain component. */
  container?: false;
}

export interface NewComponentSpec {
  id: string;
  label: string;
  kind: ComponentKind;
  description?: string;
  covers: string[];
  status?: "planned";
  goal?: string;
  /** Codebase ID; nested components inherit their parent's. */
  codebase?: string;
  /** For a planned component: the change it's part of. */
  change?: string;
  /** Make it a virtual container (top-level modules only). */
  container?: boolean;
}

/** A map opened before: its repo root and its name (system.md's label). */
export interface RecentMap {
  root: string;
  label: string;
}

export interface CoverResult {
  covers: string[];
  /** Paths that couldn't become covers, e.g. outside the repo. */
  errors: string[];
}

/** The API preload exposes to the renderer as `window.codemap`. */
export interface CodemapBridge {
  onState(cb: (state: EditorState) => void): () => void;
  refresh(): Promise<void>;
  /** Empty the Live changes list. */
  clearChanges(): Promise<void>;
  /** Pick a folder with `.codemap/` and open its map in this window. */
  openRepo(): Promise<void>;
  /** Maps opened recently, newest first (ones that no longer exist are dropped). */
  recentMaps(): Promise<RecentMap[]>;
  /** Open the map at `root` in this window; false if it isn't a Codemap repo. */
  openMap(root: string): Promise<boolean>;
  /** Open a component's code in the user's editor (its folder, or its files); `notice` says what happened if not quite that. */
  openCode(id: string): Promise<{ notice?: string }>;
  /** Open one file in the user's editor, at `line` if given (a violation). */
  openFile(file: string, line?: number): Promise<{ notice?: string }>;
  /** Save where a node sits in a view (`system`, or the container or component the view is inside). */
  savePosition(view: string, id: string, p: Position): Promise<void>;
  /** Save the size a box was resized to; `null` forgets it. */
  saveSize(id: string, size: Size | null): Promise<void>;
  /** Remember the open view for next time, on this machine. */
  saveView(view: SavedView): Promise<void>;
  /** Open a folder in Finder. */
  openFolder(path: string): Promise<void>;
  revealFile(file: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /** Copy `codemap brief <id>` for a component to the clipboard, for any planning skill. */
  copyBrief(id: string): Promise<void>;
  /** Change a component's label, description and/or covers; rejects with the error message on failure. */
  updateComponent(id: string, update: ComponentEdit): Promise<void>;
  createComponent(spec: NewComponentSpec): Promise<void>;
  /** Add an open goal to a component, optionally as part of a change; resolves to its ID (made from the text). */
  addGoal(componentId: string, text: string, change?: string): Promise<string>;
  /** Make a goal part of a change, or (null) take it out of one. */
  setGoalChange(componentId: string, goalId: string, change: string | null): Promise<void>;
  /** Why `id` can't be used for a new change, or undefined if it can. */
  checkChangeId(id: string): Promise<string | undefined>;
  /** Create a change: a design spanning components, before it's built. */
  createChange(spec: { id: string; title: string }): Promise<void>;
  /** Rename a change, or set (empty: remove) where its design came from. */
  updateChange(id: string, update: { title?: string; source?: string }): Promise<void>;
  /** Hand the design of a change back to the Claude session waiting on it. */
  designDone(changeId: string): Promise<void>;
  /** Add, answer, resolve, reopen or remove a note on a change. */
  editNote(changeId: string, edit: NoteEdit): Promise<void>;
  /** Delete a change once no goals are left. */
  finishChange(id: string): Promise<void>;
  /** Copy `codemap brief --change <id>`: the whole design, self-contained. */
  copyChangeBrief(id: string): Promise<void>;
  /** Change an open goal's text. */
  updateGoal(componentId: string, goalId: string, text: string): Promise<void>;
  /**
   * Remove a goal from the map. Its planned connections stay as ordinary lines (`keep`: it's built) or go
   * with it (`drop`: it's no longer wanted).
   */
  /** `notes`: when a kept line merges into one that already works, fold its note in or keep that line's note. */
  removeGoal(componentId: string, goalId: string, lines?: "keep" | "drop", notes?: "fold" | "keep"): Promise<void>;
  /** How a component's own code is organised today: references, hubs, loops, layers, entry points, tests. */
  componentStructure(id: string): Promise<ComponentStructure>;
  /** What these nested components would take and the lines the code needs between them; nothing changes. */
  tryGrouping(parent: string, groups: DescribeGroup[]): Promise<GroupingResult>;
  /** Write the nested components with the lines the code needs (checked again first); `description` fills in the parent's. */
  writeGrouping(parent: string, groups: DescribeGroup[], description?: string): Promise<void>;
  /** Drop a describe proposal without writing it (a waiting Claude session hears it was dismissed). */
  dismissDescribe(component: string): Promise<void>;
  /** What deleting a component or virtual container would remove; nothing changes. `nested`: what happens to the components inside it. */
  planDeleteComponent(id: string, nested?: NestedChoice): Promise<DeletePlan>;
  /** Delete a component's map folder and lines to it; its source files stay and become unmapped. */
  deleteComponent(id: string, nested?: NestedChoice): Promise<void>;
  /** Move a component (and its nested components) inside `parent`, or to the top level; resolves to its new ID. */
  moveComponent(id: string, parent: string | undefined): Promise<string>;
  /** Why the move can't happen, or undefined if it can. */
  checkMoveComponent(id: string, parent: string | undefined): Promise<string | undefined>;
  /** Why the two components can't be connected, or undefined if they can (one end must be planned). */
  checkConnect(line: LineRef): Promise<string | undefined>;
  /** Add a planned connection with a note on what it means. */
  connectComponents(line: LineRef & { note: string }): Promise<void>;
  /** Change the note on a line; an empty note removes it. */
  setLineNote(line: LineRef, note: string): Promise<void>;
  /** Remove a planned connection. */
  disconnectComponents(line: LineRef): Promise<void>;
  /** Plan the removal of a line that works today, for an open goal or a new one; resolves to the goal's ID. */
  planRemoval(line: LineRef, goal: RemovalGoal): Promise<string>;
  /** Keep a line whose removal was planned. */
  keepLine(line: LineRef): Promise<void>;
  /** Why `id` can't be used for a new component (in `codebase`, for a top-level one), or undefined if it can. */
  checkNewComponentId(id: string, codebase?: string): Promise<string | undefined>;
  /** What a component with these covers would own; `componentId` is the component being edited or created. */
  previewCovers(covers: string[], componentId?: string): Promise<CoverPreview>;
  /** Open a file/folder picker at the repo root; returns covers for the chosen paths. */
  pickCovers(): Promise<CoverResult>;
  /** Covers for files or folders dropped onto the editor. */
  dropCovers(files: File[]): Promise<CoverResult>;
  /** Add or update a codebase: name and repo go in system.md, the local path in .codemap/local.yaml. */
  saveCodebase(spec: CodebaseSpec): Promise<void>;
  /** Remove a codebase no component uses any more. */
  removeCodebase(id: string): Promise<void>;
  /** Why `id` can't be used for a new codebase, or undefined if it can. */
  checkCodebaseId(id: string): Promise<string | undefined>;
  /** Pick a folder (a codebase's local checkout); undefined if cancelled. */
  pickFolder(): Promise<string | undefined>;

  // Workspaces (docs/specs/multi-repo.md)
  /** Workspaces on this machine. */
  workspaces(): Promise<RegisteredWorkspace[]>;
  /** Show this repo in a workspace, or (null) on its own. */
  useWorkspace(dir: string | null): Promise<void>;
  /** Make a workspace in a folder the user picks, with this repo in it; resolves to its folder. */
  createWorkspace(): Promise<string | undefined>;
  /** Add or update a repo in the open workspace. */
  saveWorkspaceRepo(spec: WorkspaceRepoSpec): Promise<void>;
  /** Take a repo out of the open workspace (its own map is untouched). */
  removeWorkspaceRepo(id: string): Promise<void>;
  /** Fetch the map files of repos that aren't checked out (all, or these); resolves to failures by repo ID. */
  fetchWorkspace(ids?: string[]): Promise<Record<string, string>>;
  /** Add a repo by picking its folder (offers to set up a map); resolves to its root. */
  addRepoFolder(): Promise<string | undefined>;
  /** Set up a Codemap map in a checked-out repo that has none. */
  setUpMap(root: string): Promise<void>;
  /** Clone a repo known only by URL, into a folder the user picks. */
  cloneRepo(id: string): Promise<string | undefined>;
  /** Pick where a repo is checked out. */
  locateRepo(id: string): Promise<string | undefined>;
  /** Add a repo to the open workspace (asking for a workspace folder first if there's none); optionally set up its map. */
  addWorkspaceRepo(spec: WorkspaceRepoSpec, opts: { setUpMap?: boolean }): Promise<void>;
  /** Link a planned codebase to its repo (picked or created): its planned components move into the repo's map. */
  linkPlanned(repoId: string, url?: string): Promise<LinkResult | undefined>;
  /** Open an http(s) link (a pull request) in the browser. */
  openUrl(url: string): Promise<void>;
  /** A pull request's state (GitHub, via gh); undefined elsewhere or when gh can't tell. */
  prStatus(url: string): Promise<PrStatus | undefined>;
  /** Suggest whether a workspace repo is the user's own, from its CODEOWNERS. */
  guessMine(repoId: string): Promise<OwnershipGuess>;
  /** What moving this map's components for a codebase into its own map would do. */
  planMove(codebase: string): Promise<MovePlan>;
  /** Move them (spec §11); resolves to what happened. */
  moveToRepo(codebase: string): Promise<MoveResult>;
  /** Record another repo's port as it is now (`<codebase>:<Port>`): Accept on a line to it. */
  approveUse(key: string): Promise<void>;
}
