import { describe, expect, it } from "vitest";
import { resolveOwnership } from "../src/ownership.js";
import type { Component, CodeMap, Config } from "../src/types.js";

const component = (id: string, covers: string[], parent?: string): Component => ({
  id,
  label: id,
  kind: "module",
  covers,
  ports: [],
  lines: [],
  dragons: false,
  parent,
  file: `docs/arch/${id}/x.md`,
  extra: {},
});
const map = (components: Component[]): CodeMap => ({ mapRoot: "docs/arch", systemLabel: "S", codebases: [], components, lines: [], ports: [] });
const config: Config = { mapRoot: "docs/arch", adapters: [], strict: false, include: ["app/**"], exclude: ["docs/arch/**"], checks: {} };

describe("resolveOwnership", () => {
  it("applies globs, single files and negations", () => {
    const o = resolveOwnership(
      map([component("payments", ["app/payments/**", "app/models/charge.rb", "!app/payments/legacy/**"])]),
      ["app/payments/a.rb", "app/payments/legacy/b.rb", "app/models/charge.rb", "app/models/user.rb"],
      config,
    );
    expect(o.filesByComponent.get("payments")).toEqual(["app/payments/a.rb", "app/models/charge.rb"]);
    expect(o.unmapped).toEqual(["app/payments/legacy/b.rb", "app/models/user.rb"]);
  });

  it("gives files to the deepest nested component", () => {
    const o = resolveOwnership(
      map([component("orders", ["app/orders/**"]), component("orders/fulfilment", ["app/orders/fulfilment/**"], "orders")]),
      ["app/orders/a.rb", "app/orders/fulfilment/b.rb"],
      config,
    );
    expect(o.owner.get("app/orders/fulfilment/b.rb")).toBe("orders/fulfilment");
    expect(o.findings).toEqual([]);
  });

  it("never reports excluded or non-included files", () => {
    const o = resolveOwnership(map([]), ["docs/arch/x.md", "README.md", "app/a.rb"], config);
    expect(o.unmapped).toEqual(["app/a.rb"]);
  });
});
