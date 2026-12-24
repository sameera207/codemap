// The adapter against the conformance suite in @codemap/contract: its exact output for test/fixtures/rails_app.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readExpected, runConformance } from "@codemap/contract/conformance";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const hasRuby = spawnSync("ruby", ["-e", "require 'prism'; exit(Gem::Version.new(Prism::VERSION) >= Gem::Version.new('1.0') ? 0 : 1)"]).status === 0;

describe.skipIf(!hasRuby)("adapter contract", () => {
  const { root, expected } = readExpected(path("expected.json"));
  it.each(hasRuby ? runConformance([path("../exe/codemap-adapter-ruby")], root, expected) : [])("$name", ({ problems }) => {
    expect(problems).toEqual([]);
  });
  it.skipIf(hasRuby)("needs Ruby with prism 1.0+", () => {});
});
