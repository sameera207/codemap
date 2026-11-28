import picomatch from "picomatch";
import { isExternalComponent } from "./codebases.js";
import type { CodeMap, Config, Finding } from "./types.js";

export interface Ownership {
  /** File → owning component ID. Files in overlapping components have no owner. */
  owner: Map<string, string>;
  filesByComponent: Map<string, string[]>;
  /** Included files covered by no component (terra incognita). */
  unmapped: string[];
  findings: Finding[];
}

export function isAncestor(ancestor: string, id: string): boolean {
  return id.startsWith(ancestor + "/");
}

/** Same component, or one nested inside the other. */
export function related(a: string, b: string): boolean {
  return a === b || isAncestor(a, b) || isAncestor(b, a);
}

const OPTS = { dot: true };

export function matcher(globs: string[]): (file: string) => boolean {
  return globs.length ? picomatch(globs, OPTS) : () => false;
}

interface ComponentMatcher {
  id: string;
  positives: { glob: string; test: (f: string) => boolean; hits: number }[];
  negated: (f: string) => boolean;
}

/**
 * Resolve which component owns each file (SPEC §2 ownership rules, D7). A file matched by a component and
 * one of its nested components belongs to the deepest component; any other double match is an overlap.
 */
export function resolveOwnership(map: CodeMap, files: string[], config: Config): Ownership {
  const excluded = matcher(config.exclude);
  const included = matcher(config.include);
  const candidates = files.filter((f) => !excluded(f));

  // Components in another codebase cover files in that repo, not this one: leave them out.
  const components: ComponentMatcher[] = map.components.filter((b) => !isExternalComponent(map, b)).map((b) => ({
    id: b.id,
    positives: b.covers.filter((g) => !g.startsWith("!")).map((glob) => ({ glob, test: picomatch(glob, OPTS), hits: 0 })),
    negated: matcher(b.covers.filter((g) => g.startsWith("!")).map((g) => g.slice(1))),
  }));

  const owner = new Map<string, string>();
  const filesByComponent = new Map<string, string[]>(map.components.map((b) => [b.id, []]));
  const unmapped: string[] = [];
  const findings: Finding[] = [];

  for (const file of candidates) {
    const matched: string[] = [];
    for (const component of components) {
      let hit = false;
      for (const p of component.positives) {
        if (p.test(file)) {
          p.hits++;
          hit = true;
        }
      }
      if (hit && !component.negated(file)) matched.push(component.id);
    }
    const deepest = matched.filter((id) => !matched.some((other) => isAncestor(id, other)));
    if (deepest.length === 1) {
      owner.set(file, deepest[0]);
      filesByComponent.get(deepest[0])!.push(file);
    } else if (deepest.length > 1) {
      const [a, b] = deepest;
      findings.push({ check: "overlap", severity: "error", component: a, target: b, file, message: `${file} is covered by both ${deepest.join(" and ")}` });
    } else if (included(file)) {
      unmapped.push(file);
    }
  }

  for (const file of unmapped) {
    findings.push({ check: "unmapped", severity: "warning", file, message: `${file} is not covered by any component` });
  }
  // A planned component isn't built yet, so its covers matching nothing is expected.
  const planned = new Set(map.components.filter((b) => b.status === "planned").map((b) => b.id));
  for (const component of components) {
    if (planned.has(component.id)) continue;
    for (const p of component.positives) {
      if (p.hits === 0) {
        const file = map.components.find((b) => b.id === component.id)?.file;
        findings.push({ check: "stale-cover", severity: "warning", component: component.id, file, message: `cover "${p.glob}" in ${component.id} matches no files` });
      }
    }
  }
  return { owner, filesByComponent, unmapped, findings };
}
