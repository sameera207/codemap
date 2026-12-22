import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { otherInstalledEditor } from "../src/main/installedApp.js";

const EXE = "Codemap.app/Contents/MacOS/Codemap";
let root: string;
const make = (p: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), "");
  return join(root, p);
};
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "codemap-app-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("a copy elsewhere restarts into the installed editor", () => {
  const installed = make(`home/editor/${EXE}`);
  expect(otherInstalledEditor(join(root, "home"), make(`Applications/${EXE}`))).toBe(installed);
});

it("the installed editor, or a link to it, restarts as itself", () => {
  const installed = make(`home/editor/${EXE}`);
  expect(otherInstalledEditor(join(root, "home"), installed)).toBeUndefined();
  mkdirSync(join(root, "Applications"));
  symlinkSync(join(root, "home/editor/Codemap.app"), join(root, "Applications/Codemap.app"));
  expect(otherInstalledEditor(join(root, "home"), join(root, "Applications", EXE))).toBeUndefined();
});

it("with no installed editor, there's nothing else to open", () => {
  expect(otherInstalledEditor(join(root, "home"), make(`Applications/${EXE}`))).toBeUndefined();
});
