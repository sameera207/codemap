import { describe, expect, it } from "vitest";
import { ownerIndex, recordChanges, type Snapshot } from "../src/main/changes.js";

const snap = (files: string[], filesByComponent: Record<string, string[]> = {}, unmapped: string[] = []): Snapshot => ({
  files: new Set(files),
  owner: ownerIndex(filesByComponent),
  unmapped: new Set(unmapped),
  mapRoot: "docs/arch",
});

describe("ownerIndex", () => {
  it("picks the deepest component that lists a file", () => {
    const owner = ownerIndex({ editor: ["apps/editor/src/main/main.ts", "apps/editor/package.json"], "editor/main": ["apps/editor/src/main/main.ts"] });
    expect(owner.get("apps/editor/src/main/main.ts")).toBe("editor/main");
    expect(owner.get("apps/editor/package.json")).toBe("editor");
  });
});

describe("recordChanges", () => {
  const before = snap(["a.ts", "gone.ts", "docs/arch/x.md"], { core: ["a.ts", "gone.ts"] });

  it("tells new, edited and deleted files apart, with their component or place", () => {
    const after = snap(["a.ts", "b.ts", "stray.ts", "docs/arch/x.md"], { core: ["a.ts", "b.ts"] }, ["stray.ts"]);
    const touched = new Map([
      ["a.ts", 1],
      ["b.ts", 2],
      ["gone.ts", 3],
      ["stray.ts", 4],
      ["docs/arch/x.md", 5],
    ]);
    expect(recordChanges([], touched, before, after)).toEqual([
      { file: "docs/arch/x.md", kind: "edited", at: 5, place: "map" },
      { file: "stray.ts", kind: "new", at: 4, place: "unmapped" },
      { file: "gone.ts", kind: "deleted", at: 3, component: "core" },
      { file: "b.ts", kind: "new", at: 2, component: "core" },
      { file: "a.ts", kind: "edited", at: 1, component: "core" },
    ]);
  });

  it("leaves out ignored and temp files and Codemap's own state", () => {
    const after = snap(["a.ts", ".codemap/layout.json"]);
    const touched = new Map([
      [".a.ts.swp", 1],
      [".codemap/layout.json", 2],
    ]);
    expect(recordChanges([], touched, before, after)).toEqual([]);
  });

  it("keeps one entry per file, newest first; a new file stays new while edited again", () => {
    const after = snap(["a.ts", "b.ts"], { core: ["a.ts", "b.ts"] });
    const first = recordChanges([], new Map([["b.ts", 1]]), before, after);
    const second = recordChanges(first, new Map([["a.ts", 2]]), after, after);
    const third = recordChanges(second, new Map([["b.ts", 3]]), after, after);
    expect(third.map((c) => [c.file, c.kind, c.at])).toEqual([
      ["b.ts", "new", 3],
      ["a.ts", "edited", 2],
    ]);
  });

  it("caps the list", () => {
    const files = Array.from({ length: 5 }, (_, i) => `f${i}.ts`);
    const after = snap(files);
    const list = recordChanges([], new Map(files.map((f, i) => [f, i])), snap([]), after, 3);
    expect(list.map((c) => c.file)).toEqual(["f4.ts", "f3.ts", "f2.ts"]);
  });
});
