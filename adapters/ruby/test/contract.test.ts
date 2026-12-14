// The adapter's output, checked with the validators core runs on every adapter (@codemap/contract).
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateDescribe, validateEdges, validateSignatures } from "@codemap/contract";

const here = dirname(fileURLToPath(import.meta.url));
const exe = join(here, "..", "exe", "codemap-adapter-ruby");
const fixture = join(here, "fixtures", "rails_app");
const hasRuby = spawnSync("ruby", ["-e", "require 'prism'; exit(Gem::Version.new(Prism::VERSION) >= Gem::Version.new('1.0') ? 0 : 1)"]).status === 0;
const run = (...args: string[]) => JSON.parse(execFileSync(exe, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));

describe.skipIf(!hasRuby)("AdapterContract", () => {
  it("describe", () => {
    expect(validateDescribe(run("describe")).language).toBe("ruby");
  });

  it("edges", () => {
    const edges = validateEdges(run("edges", "--root", fixture));
    expect(edges.length).toBeGreaterThan(10);
    expect(edges.map((e) => e.kind)).toEqual(expect.arrayContaining(["constant", "require", "package"]));
  });

  it("signatures", () => {
    const sigs = validateSignatures(run("signatures", "--root", fixture, "--file", "app/services/billing/charge.rb", "--symbol", "Billing::Charge"));
    expect(sigs.map((s) => s.name)).toEqual(["for", "new", "call"]);
  });
});
