import { describe, expect, it } from "vitest";
import { editorCommand, openPlan } from "../src/codeEditor.js";

describe("openPlan", () => {
  it("opens the folder when the covers resolve to one", () => {
    expect(openPlan(["src/orders/**"], ["src/orders/a.ts"])).toEqual({ kind: "folder", paths: ["src/orders"] });
    expect(openPlan(["app/billing/"], [])).toEqual({ kind: "folder", paths: ["app/billing"] });
  });

  it("opens the files when there are 20 or fewer, and nothing when there are none", () => {
    expect(openPlan(["src/a.ts", "lib/b/**"], ["src/a.ts", "lib/b/c.ts"])).toEqual({ kind: "files", paths: ["lib/b/c.ts", "src/a.ts"] });
    expect(openPlan(["src/**/*.ts", "!src/x.ts"], [])).toBeUndefined();
  });

  it("past 20 files, opens the folder holding most of them and says so", () => {
    const files = [...Array.from({ length: 15 }, (_, i) => `app/models/m${i}.rb`), ...Array.from({ length: 10 }, (_, i) => `lib/l${i}.rb`)];
    const plan = openPlan(["app/models/*.rb", "lib/*.rb"], files)!;
    expect(plan).toMatchObject({ kind: "folder", paths: ["app/models"] });
    expect(plan.notice).toMatch(/app\/models, which holds 15 of its 25 files/);
  });
});

describe("editorCommand", () => {
  const targets = [{ path: "/r/src/a.ts", line: 4 }, { path: "/r/src/b.ts" }];

  it("uses the configured editor, with each one's way of going to a line", () => {
    expect(editorCommand("code", {}, targets)).toEqual({ command: "code", args: ["-g", "/r/src/a.ts:4", "/r/src/b.ts"] });
    expect(editorCommand("cursor", {}, targets)?.args).toEqual(["-g", "/r/src/a.ts:4", "/r/src/b.ts"]);
    expect(editorCommand("zed", {}, targets)?.args).toEqual(["/r/src/a.ts:4", "/r/src/b.ts"]);
    expect(editorCommand('"/Applications/My Editor/bin/ed2" --new {files}', {}, targets)).toEqual({ command: "/Applications/My Editor/bin/ed2", args: ["--new", "/r/src/a.ts", "/r/src/b.ts"] });
  });

  it("falls back to $VISUAL, then $EDITOR, skipping terminal editors, then the OS default", () => {
    expect(editorCommand(undefined, { VISUAL: "code --wait", EDITOR: "vim" }, targets)?.command).toBe("code");
    expect(editorCommand(undefined, { VISUAL: "nvim", EDITOR: "zed" }, targets)?.command).toBe("zed");
    expect(editorCommand(undefined, { EDITOR: "vim" }, targets)).toBeUndefined();
    expect(editorCommand(undefined, {}, targets)).toBeUndefined();
  });
});
