import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { Signature } from "@portolan/contract";

function fromParams(name: string, params: ts.NodeArray<ts.ParameterDeclaration>, sf: ts.SourceFile): Signature {
  const out = params
    .filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"))
    .map((p) => ({
      name: p.name.getText(sf),
      kind: p.dotDotDotToken ? ("rest" as const) : p.questionToken || p.initializer ? ("opt" as const) : ("req" as const),
    }));
  return { name, params: out, arity: out.filter((p) => p.kind === "req").length };
}

function isPublic(m: ts.ClassElement): boolean {
  const mods = ts.canHaveModifiers(m) ? ts.getModifiers(m) : undefined;
  return !mods?.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword) && !(m.name && ts.isPrivateIdentifier(m.name));
}

/**
 * The callable surface of `symbol` in `file`: a function, a class's public methods, an
 * interface's methods, or a const bound to a function.
 */
export function extractSignatures(root: string, file: string, symbol: string): Signature[] {
  const abs = join(root, file);
  const sf = ts.createSourceFile(abs, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true);
  const out: Signature[] = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === symbol) {
      out.push(fromParams(symbol, stmt.parameters, sf));
    } else if (ts.isClassDeclaration(stmt) && stmt.name?.text === symbol) {
      for (const m of stmt.members) {
        if (ts.isMethodDeclaration(m) && m.name && isPublic(m)) out.push(fromParams(m.name.getText(sf), m.parameters, sf));
        if (ts.isConstructorDeclaration(m)) out.push(fromParams("constructor", m.parameters, sf));
      }
    } else if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === symbol) {
      for (const m of stmt.members) {
        if (ts.isMethodSignature(m)) out.push(fromParams(m.name.getText(sf), m.parameters, sf));
        if (ts.isPropertySignature(m) && m.type && ts.isFunctionTypeNode(m.type)) out.push(fromParams(m.name.getText(sf), m.type.parameters, sf));
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === symbol && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
          out.push(fromParams(symbol, d.initializer.parameters, sf));
        }
      }
    }
  }
  return out;
}
