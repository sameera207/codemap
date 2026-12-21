import { describe, expect, it } from "vitest";
import { EntryNoun, entryNoun, sharedNoun } from "../src/renderer/nouns.js";

describe("what a line goes through, in the component kind's words", () => {
  it("names it by kind", () => {
    expect(entryNoun("module")).toBe("port");
    expect(entryNoun(undefined)).toBe("port");
    expect(entryNoun("http_api", 2)).toBe("endpoints");
    expect(entryNoun("queue")).toBe("message");
    expect(EntryNoun("database", 2)).toBe("Tables");
  });
  it("falls back to entry point when kinds differ", () => {
    expect(sharedNoun(["http_api", "http_api"])).toBe("endpoint");
    expect(sharedNoun(["module", "queue"])).toBe("entry point");
    expect(sharedNoun(["module", "queue"], 2)).toBe("entry points");
  });
});
