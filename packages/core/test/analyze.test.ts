import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyze } from "../src/index.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));

describe("checks on fixtures/node-sample", async () => {
  const a = await analyze(fixture);
  const by = (check: string) => a.findings.filter((f) => f.check === check);

  it("resolves ownership, nested and overlapping", () => {
    expect(a.filesByComponent.orders).toEqual(["src/orders/checkout.ts"]);
    expect(a.filesByComponent.legacy).toEqual(["src/legacy/report.ts"]);
    expect(a.unmapped).toEqual(["src/unmapped.ts"]);
  });

  it("flags an undeclared line", () => {
    expect(by("boundary")).toMatchObject([{ component: "orders", target: "notifications", file: "src/orders/checkout.ts", line: 2, severity: "error" }]);
  });

  it("allows declared lines and library imports", () => {
    const declared = a.observed.filter((o) => o.declared).map((o) => `${o.from}->${o.to}`);
    expect(declared).toEqual(["orders->payments", "orders->shared", "payments->shared"]);
  });

  it("enforces library and external kind rules", () => {
    expect(by("library")).toMatchObject([{ component: "shared", target: "orders" }]);
    expect(by("external")).toMatchObject([{ component: "orders", target: "stripe", line: 4 }]);
  });

  it("reports overlap, unmapped and stale covers", () => {
    expect(by("overlap")).toMatchObject([{ component: "legacy", target: "orders", file: "src/orders/old.ts" }]);
    expect(by("unmapped")).toMatchObject([{ file: "src/unmapped.ts", severity: "warning" }]);
    expect(by("stale-cover")).toMatchObject([{ component: "legacy" }]);
  });

  it("has up-to-date Mermaid and a valid map", () => {
    expect(by("mermaid")).toEqual([]);
    expect(by("map")).toEqual([]);
    expect(by("parse")).toEqual([]);
  });

  it("scopes reference checks to changed files", async () => {
    const scoped = await analyze(fixture, { files: ["src/payments/charge.ts"] });
    expect(scoped.findings.filter((f) => f.severity === "error")).toEqual([]);
    const old = await analyze(fixture, { files: ["src/orders/old.ts"] });
    expect(old.findings.map((f) => f.check)).toEqual(["overlap"]);
  });

  it("promotes warnings in strict mode, except in dragon components", async () => {
    const strict = await analyze(fixture, { strict: true });
    expect(strict.findings.find((f) => f.check === "unmapped")?.severity).toBe("error");
    expect(strict.findings.find((f) => f.check === "stale-cover")?.severity).toBe("warning");
  });
});
