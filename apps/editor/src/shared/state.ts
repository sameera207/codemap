import type { Analysis, BoxKind, CodebaseSpec, CoverPreview, DeletePlan, LineRef } from "@codemap/core";

/** Everything the renderer needs to draw one repo; sent from main on every check run. */
export interface EditorState {
  root: string;
  analysis?: Analysis;
  /** Per box: each `covers` entry and how many repo files it matches (live match count). */
  coverStats: Record<string, { glob: string; count: number }[]>;
  /** Box positions from `.codemap/layout.json`, if any. */
  layout: Record<string, { x: number; y: number }>;
  ranAt: number;
  running: boolean;
  error?: string;
}

export interface BoxEdit {
  label?: string;
  description?: string;
  covers?: string[];
  goal?: string;
  /** `planned`, or null to mark the box built. */
  status?: "planned" | null;
  /** Codebase ID for a top-level box, or null for this repo. */
  codebase?: string | null;
}

export interface NewBoxSpec {
  id: string;
  label: string;
  kind: BoxKind;
  description?: string;
  covers: string[];
  status?: "planned";
  goal?: string;
  /** Codebase ID; nested boxes inherit their parent's. */
  codebase?: string;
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
  /** Pick a folder with `.codemap/` and open its map in this window. */
  openRepo(): Promise<void>;
  /** Maps opened recently, newest first (ones that no longer exist are dropped). */
  recentMaps(): Promise<RecentMap[]>;
  /** Open the map at `root` in this window; false if it isn't a Codemap repo. */
  openMap(root: string): Promise<boolean>;
  /** Open a folder in Finder. */
  openFolder(path: string): Promise<void>;
  revealFile(file: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /** Copy `codemap brief <id>` for a box to the clipboard, for any planning skill. */
  copyBrief(id: string): Promise<void>;
  /** Change a box's label, description and/or covers; rejects with the error message on failure. */
  updateBox(id: string, update: BoxEdit): Promise<void>;
  createBox(spec: NewBoxSpec): Promise<void>;
  /** What deleting a box would remove; nothing changes. */
  planDeleteBox(id: string): Promise<DeletePlan>;
  /** Delete a box's map folder and lines to it; its source files stay and become unmapped. */
  deleteBox(id: string): Promise<void>;
  /** Move a box (and its nested boxes) inside `parent`, or to the top level; resolves to its new ID. */
  moveBox(id: string, parent: string | undefined): Promise<string>;
  /** Why the move can't happen, or undefined if it can. */
  checkMoveBox(id: string, parent: string | undefined): Promise<string | undefined>;
  /** Why the two boxes can't be connected, or undefined if they can (one end must be planned). */
  checkConnect(line: LineRef): Promise<string | undefined>;
  /** Add a planned connection with a note on what it means. */
  connectBoxes(line: LineRef & { note: string }): Promise<void>;
  /** Change the note on a line; an empty note removes it. */
  setLineNote(line: LineRef, note: string): Promise<void>;
  /** Remove a planned connection. */
  disconnectBoxes(line: LineRef): Promise<void>;
  /** Why `id` can't be used for a new box, or undefined if it can. */
  checkNewBoxId(id: string): Promise<string | undefined>;
  /** What a box with these covers would own; `boxId` is the box being edited or created. */
  previewCovers(covers: string[], boxId?: string): Promise<CoverPreview>;
  /** Open a file/folder picker at the repo root; returns covers for the chosen paths. */
  pickCovers(): Promise<CoverResult>;
  /** Covers for files or folders dropped onto the editor. */
  dropCovers(files: File[]): Promise<CoverResult>;
  /** Add or update a codebase: name and repo go in system.md, the local path in .codemap/local.yaml. */
  saveCodebase(spec: CodebaseSpec): Promise<void>;
  /** Remove a codebase no box uses any more. */
  removeCodebase(id: string): Promise<void>;
  /** Why `id` can't be used for a new codebase, or undefined if it can. */
  checkCodebaseId(id: string): Promise<string | undefined>;
  /** Pick a folder (a codebase's local checkout); undefined if cancelled. */
  pickFolder(): Promise<string | undefined>;
}
