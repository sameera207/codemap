import { describe, expect, it } from "vitest";
import { applyBoxUpdate } from "../src/edit.js";
import { splitFrontmatter } from "../src/markdown.js";

const BOX = `---
portolan: 1
id: core
label: Core
kind: component
covers:
  - "packages/core/**"
lines:
  - { to: contract, via: PilotContract }
---

# Core

Notes stay.
`;

describe("applyBoxUpdate", () => {
  it("renames the label and the matching heading, keeping formatting", () => {
    const out = applyBoxUpdate(BOX, { label: "Core Engine" });
    expect(out).toContain("label: Core Engine\nkind: component");
    expect(out).toContain('  - "packages/core/**"');
    expect(out).toContain("  - { to: contract, via: PilotContract }");
    expect(out).toContain("# Core Engine\n\nNotes stay.");
  });

  it("leaves a heading alone when it differs from the old label", () => {
    const out = applyBoxUpdate(BOX.replace("# Core", "# The core"), { label: "Engine" });
    expect(out).toContain("# The core");
  });

  it("adds a description after the label, then updates and removes it", () => {
    const added = applyBoxUpdate(BOX, { description: "Chart model and CLI: shared by everything" });
    expect(added).toContain("label: Core\ndescription: \"Chart model and CLI: shared by everything\"\nkind:");
    expect(splitFrontmatter(added).frontmatter?.description).toBe("Chart model and CLI: shared by everything");
    const changed = applyBoxUpdate(added, { description: "New" });
    expect(splitFrontmatter(changed).frontmatter?.description).toBe("New");
    expect(applyBoxUpdate(changed, { description: "" })).toBe(BOX);
  });

  it("rejects empty and multi-line values", () => {
    expect(() => applyBoxUpdate(BOX, { label: "  " })).toThrow(/empty/);
    expect(() => applyBoxUpdate(BOX, { description: "a\nb" })).toThrow(/single line/);
  });
});
