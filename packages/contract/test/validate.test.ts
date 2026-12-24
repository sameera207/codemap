import { describe, expect, it } from "vitest";
import { ContractError, validateDescribe, validateEdges, validateSignatures } from "../src/index.js";

describe("contract validators", () => {
  it("accepts valid output", () => {
    expect(validateDescribe({ contract: 1, language: "ruby", commands: ["edges"] }).language).toBe("ruby");
    expect(validateEdges([{ from: "a.rb", to: "b.rb", kind: "constant", line: 3 }, { from: "a.rb", package: "stripe", kind: "package", line: 1 }])).toHaveLength(2);
    expect(validateSignatures([{ name: "charge", arity: 1, params: [{ name: "id", kind: "keyreq" }] }])).toHaveLength(1);
  });

  it("accepts edges without a line, for tools that don't report one", () => {
    expect(validateEdges([{ from: "a.ex", to: "b.ex", kind: "constant" }])[0].line).toBeUndefined();
    expect(() => validateEdges([{ from: "a", to: "b", kind: "import", line: "3" }])).toThrow(/line/);
  });

  it("accepts an adapter that says it needs a build", () => {
    expect(validateDescribe({ contract: 1, language: "java", commands: ["edges"], needsBuild: true }).needsBuild).toBe(true);
    expect(() => validateDescribe({ contract: 1, language: "java", commands: [], needsBuild: "yes" })).toThrow(/needsBuild/);
  });

  it("rejects invalid output with a path", () => {
    expect(() => validateDescribe({ contract: 2, language: "x", commands: [] })).toThrow(ContractError);
    expect(() => validateEdges([{ from: "a", kind: "import", line: 1 }])).toThrow(/\$\[0\]\.to/);
    expect(() => validateEdges([{ from: "a", to: "b", kind: "teleport", line: 1 }])).toThrow(/kind/);
  });
});
