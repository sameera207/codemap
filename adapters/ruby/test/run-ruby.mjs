// Runs the minitest suite; skipped (not failed) where Ruby with Prism 1.0+ isn't installed.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const probe = spawnSync("ruby", ["-e", "require 'prism'; exit(Gem::Version.new(Prism::VERSION) >= Gem::Version.new('1.0') ? 0 : 1)"]);
if (probe.status !== 0) {
  console.log("skipping Ruby adapter tests: needs Ruby with prism 1.0+");
  process.exit(0);
}
const r = spawnSync("ruby", ["-Ilib", "-Itest", "-e", 'Dir["test/**/*_test.rb"].sort.each { |f| require File.expand_path(f) }'], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
