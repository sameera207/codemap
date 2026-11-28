import { describe, expect, it } from "vitest";
import { resolveOwnership } from "../src/ownership.js";
import type { Box, Chart, Config } from "../src/types.js";

const box = (id: string, covers: string[], parent?: string): Box => ({
  id,
  label: id,
  kind: "component",
  covers,
  ports: [],
  lines: [],
  dragons: false,
  parent,
  file: `docs/arch/${id}/x.md`,
  extra: {},
});
const chart = (boxes: Box[]): Chart => ({ chartRoot: "docs/arch", systemLabel: "S", boxes, lines: [], ports: [] });
const config: Config = { chartRoot: "docs/arch", pilots: [], strict: false, include: ["app/**"], exclude: ["docs/arch/**"] };

describe("resolveOwnership", () => {
  it("applies globs, single files and negations", () => {
    const o = resolveOwnership(
      chart([box("payments", ["app/payments/**", "app/models/charge.rb", "!app/payments/legacy/**"])]),
      ["app/payments/a.rb", "app/payments/legacy/b.rb", "app/models/charge.rb", "app/models/user.rb"],
      config,
    );
    expect(o.filesByBox.get("payments")).toEqual(["app/payments/a.rb", "app/models/charge.rb"]);
    expect(o.uncharted).toEqual(["app/payments/legacy/b.rb", "app/models/user.rb"]);
  });

  it("gives files to the deepest nested box", () => {
    const o = resolveOwnership(
      chart([box("orders", ["app/orders/**"]), box("orders/fulfilment", ["app/orders/fulfilment/**"], "orders")]),
      ["app/orders/a.rb", "app/orders/fulfilment/b.rb"],
      config,
    );
    expect(o.owner.get("app/orders/fulfilment/b.rb")).toBe("orders/fulfilment");
    expect(o.findings).toEqual([]);
  });

  it("never reports excluded or non-included files", () => {
    const o = resolveOwnership(chart([]), ["docs/arch/x.md", "README.md", "app/a.rb"], config);
    expect(o.uncharted).toEqual(["app/a.rb"]);
  });
});
