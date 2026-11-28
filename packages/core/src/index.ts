/** A box on the chart: a region of code mapped to files or globs. */
export interface Box {
  id: string;
  label: string;
  /** Files or globs this box covers. */
  covers: string[];
  kind: "component" | "port";
}

/** A port: a defined interface with in/out parameters, guarded by soundings. */
export interface Port extends Box {
  kind: "port";
  inputs: Record<string, string>;
  outputs: Record<string, string>;
}

/** A rhumb line: a dependency or call between two boxes. */
export interface RhumbLine {
  from: string;
  to: string;
  label?: string;
}

export interface Chart {
  boxes: Box[];
  lines: RhumbLine[];
}

export type SoundingResult =
  | { kind: "clear" }
  | { kind: "drift"; detail: string } // non-breaking change
  | { kind: "shoal"; detail: string } // breaking interface change
  | { kind: "uncharted"; files: string[] }; // files covered by no box
