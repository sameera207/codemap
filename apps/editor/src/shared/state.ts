import type { Analysis } from "@portolan/core";

/** Everything the renderer needs to draw one repo; sent from main on every soundings run. */
export interface EditorState {
  root: string;
  analysis?: Analysis;
  /** Per box: each `covers` entry and how many repo files it matches (live match count). */
  coverStats: Record<string, { glob: string; count: number }[]>;
  /** Box positions from `.portolan/layout.json`, if any. */
  layout: Record<string, { x: number; y: number }>;
  ranAt: number;
  running: boolean;
  error?: string;
}

/** The API preload exposes to the renderer as `window.portolan`. */
export interface PortolanBridge {
  onState(cb: (state: EditorState) => void): () => void;
  refresh(): Promise<void>;
  openRepo(): Promise<void>;
  revealFile(file: string): Promise<void>;
  /** Change a box's label and/or description; rejects with the error message on failure. */
  updateBox(id: string, update: { label?: string; description?: string }): Promise<void>;
}
