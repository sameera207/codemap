import picomatch from "picomatch";
import type { Chart, Config, Finding } from "./types.js";

export interface Ownership {
  /** File → owning box ID. Files in overlapping boxes have no owner. */
  owner: Map<string, string>;
  filesByBox: Map<string, string[]>;
  /** Included files covered by no box (terra incognita). */
  uncharted: string[];
  findings: Finding[];
}

export function isAncestor(ancestor: string, id: string): boolean {
  return id.startsWith(ancestor + "/");
}

/** Same box, or one nested inside the other. */
export function related(a: string, b: string): boolean {
  return a === b || isAncestor(a, b) || isAncestor(b, a);
}

const OPTS = { dot: true };

export function matcher(globs: string[]): (file: string) => boolean {
  return globs.length ? picomatch(globs, OPTS) : () => false;
}

interface BoxMatcher {
  id: string;
  positives: { glob: string; test: (f: string) => boolean; hits: number }[];
  negated: (f: string) => boolean;
}

/**
 * Resolve which box owns each file (SPEC §2 ownership rules, D7). A file matched by a box and
 * one of its nested boxes belongs to the deepest box; any other double match is an overlap.
 */
export function resolveOwnership(chart: Chart, files: string[], config: Config): Ownership {
  const excluded = matcher(config.exclude);
  const included = matcher(config.include);
  const candidates = files.filter((f) => !excluded(f));

  const boxes: BoxMatcher[] = chart.boxes.map((b) => ({
    id: b.id,
    positives: b.covers.filter((g) => !g.startsWith("!")).map((glob) => ({ glob, test: picomatch(glob, OPTS), hits: 0 })),
    negated: matcher(b.covers.filter((g) => g.startsWith("!")).map((g) => g.slice(1))),
  }));

  const owner = new Map<string, string>();
  const filesByBox = new Map<string, string[]>(chart.boxes.map((b) => [b.id, []]));
  const uncharted: string[] = [];
  const findings: Finding[] = [];

  for (const file of candidates) {
    const matched: string[] = [];
    for (const box of boxes) {
      let hit = false;
      for (const p of box.positives) {
        if (p.test(file)) {
          p.hits++;
          hit = true;
        }
      }
      if (hit && !box.negated(file)) matched.push(box.id);
    }
    const deepest = matched.filter((id) => !matched.some((other) => isAncestor(id, other)));
    if (deepest.length === 1) {
      owner.set(file, deepest[0]);
      filesByBox.get(deepest[0])!.push(file);
    } else if (deepest.length > 1) {
      const [a, b] = deepest;
      findings.push({ check: "overlap", severity: "error", box: a, target: b, file, message: `${file} is covered by both ${deepest.join(" and ")}` });
    } else if (included(file)) {
      uncharted.push(file);
    }
  }

  for (const file of uncharted) {
    findings.push({ check: "uncharted", severity: "warning", file, message: `${file} is not covered by any box` });
  }
  // A planned box isn't built yet, so its covers matching nothing is expected.
  const planned = new Set(chart.boxes.filter((b) => b.status === "planned").map((b) => b.id));
  for (const box of boxes) {
    if (planned.has(box.id)) continue;
    for (const p of box.positives) {
      if (p.hits === 0) {
        const file = chart.boxes.find((b) => b.id === box.id)?.file;
        findings.push({ check: "stale-cover", severity: "warning", box: box.id, file, message: `cover "${p.glob}" in ${box.id} matches no files` });
      }
    }
  }
  return { owner, filesByBox, uncharted, findings };
}
