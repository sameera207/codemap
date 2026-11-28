import { describe, expect, it } from "vitest";
import { extractGenerated, replaceGenerated, splitFrontmatter } from "../src/markdown.js";

describe("generated blocks", () => {
  it("replaces only between markers and preserves notes", () => {
    const text = "---\ncodemap: 1\n---\n\n# Component\n\nNotes.\n\n<!-- codemap:generated:start -->\nold\n<!-- codemap:generated:end -->\n\nMore notes.\n";
    const out = replaceGenerated(text, "new");
    expect(out).toContain("Notes.");
    expect(out).toContain("More notes.");
    expect(extractGenerated(out)).toBe("new");
  });

  it("appends a block when there is none", () => {
    expect(replaceGenerated("# Component\n", "x")).toBe("# Component\n\n<!-- codemap:generated:start -->\nx\n<!-- codemap:generated:end -->\n");
  });

  it("parses frontmatter", () => {
    expect(splitFrontmatter("---\nid: a\n---\nbody").frontmatter).toEqual({ id: "a" });
    expect(splitFrontmatter("no frontmatter").frontmatter).toBeUndefined();
  });
});
