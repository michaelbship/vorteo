import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = path.resolve(__dirname, "..");

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(entryPath);
    }
    return /\.tsx?$/.test(entry.name) ? [entryPath] : [];
  });
}

function containsEagerStyleRead(initializer: ts.Expression): boolean {
  if (ts.isFunctionLike(initializer)) {
    return false;
  }

  let found = false;

  function visit(node: ts.Node): void {
    if (node !== initializer && ts.isFunctionLike(node)) {
      return;
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text !== "StyleSheet" &&
      /styles$/i.test(node.expression.text)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(initializer);
  return found;
}

function findEagerModuleStyleReads(filePath: string): string[] {
  const source = readFileSync(filePath, "utf8");
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  return sourceFile.statements.flatMap((statement) => {
    if (!ts.isVariableStatement(statement)) {
      return [];
    }
    return statement.declarationList.declarations.flatMap((declaration) => {
      if (!declaration.initializer || !containsEagerStyleRead(declaration.initializer)) {
        return [];
      }
      const line =
        sourceFile.getLineAndCharacterOfPosition(declaration.getStart(sourceFile)).line + 1;
      return [`${path.relative(SOURCE_ROOT, filePath)}:${line}`];
    });
  });
}

// The hex colour helpers in `utils/color.ts` throw on a CSS variable. On web a stylesheet factory
// receives `var(--colors-…)` strings, so calling one there breaks the stylesheet; compute the colour
// in `finishTheme` instead. Native and unit tests pass hex colours, so only this scan catches it.
const HEX_ONLY_COLOR_HELPERS = new Set([
  "parseHexColor",
  "opaqueHexColor",
  "hexColorWithAlpha",
  "desaturateHexColor",
]);

interface StyleScanBindings {
  styleSheetNames: Set<string>;
  unistylesNamespaces: Set<string>;
  helperAliases: Map<string, string>;
  localFunctions: Map<string, ts.FunctionLikeDeclaration>;
  localAliases: Map<string, string>;
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function collectImportBindings(
  statement: ts.ImportDeclaration,
  styleSheetNames: Set<string>,
  unistylesNamespaces: Set<string>,
  helperAliases: Map<string, string>,
): void {
  const bindings = statement.importClause?.namedBindings;
  if (!bindings) return;
  const moduleName = ts.isStringLiteral(statement.moduleSpecifier)
    ? statement.moduleSpecifier.text
    : "";
  if (ts.isNamespaceImport(bindings)) {
    if (moduleName === "react-native-unistyles") {
      unistylesNamespaces.add(bindings.name.text);
    }
    return;
  }
  for (const specifier of bindings.elements) {
    const imported = specifier.propertyName?.text ?? specifier.name.text;
    const local = specifier.name.text;
    if (moduleName === "react-native-unistyles" && imported === "StyleSheet") {
      styleSheetNames.add(local);
    }
    if (HEX_ONLY_COLOR_HELPERS.has(imported)) {
      helperAliases.set(local, imported);
    }
  }
}

function clearShadowedBinding(
  name: string,
  styleSheetNames: Set<string>,
  unistylesNamespaces: Set<string>,
  helperAliases: Map<string, string>,
  localFunctions: Map<string, ts.FunctionLikeDeclaration>,
  localAliases: Map<string, string>,
): void {
  styleSheetNames.delete(name);
  unistylesNamespaces.delete(name);
  helperAliases.delete(name);
  localFunctions.delete(name);
  localAliases.delete(name);
}

function collectVariableDeclarationBindings(
  declaration: ts.VariableDeclaration,
  styleSheetNames: Set<string>,
  unistylesNamespaces: Set<string>,
  helperAliases: Map<string, string>,
  localFunctions: Map<string, ts.FunctionLikeDeclaration>,
  localAliases: Map<string, string>,
): void {
  if (!declaration.initializer) return;
  const init = unwrapExpression(declaration.initializer);
  if (ts.isIdentifier(declaration.name)) {
    const local = declaration.name.text;
    clearShadowedBinding(
      local,
      styleSheetNames,
      unistylesNamespaces,
      helperAliases,
      localFunctions,
      localAliases,
    );
    if (ts.isFunctionLike(init)) {
      localFunctions.set(local, init);
    } else if (ts.isIdentifier(init)) {
      localAliases.set(local, init.text);
    } else if (ts.isPropertyAccessExpression(init)) {
      const prop = init.name.text;
      if (
        ts.isIdentifier(init.expression) &&
        unistylesNamespaces.has(init.expression.text) &&
        prop === "StyleSheet"
      ) {
        styleSheetNames.add(local);
      } else if (HEX_ONLY_COLOR_HELPERS.has(prop)) {
        helperAliases.set(local, prop);
      }
    }
    return;
  }
  if (ts.isObjectBindingPattern(declaration.name) && ts.isIdentifier(init)) {
    const isUnistylesNs = unistylesNamespaces.has(init.text);
    for (const element of declaration.name.elements) {
      if (!ts.isIdentifier(element.name)) continue;
      const prop =
        element.propertyName && ts.isIdentifier(element.propertyName)
          ? element.propertyName.text
          : element.name.text;
      const local = element.name.text;
      clearShadowedBinding(
        local,
        styleSheetNames,
        unistylesNamespaces,
        helperAliases,
        localFunctions,
        localAliases,
      );
      if (isUnistylesNs && prop === "StyleSheet") {
        styleSheetNames.add(local);
      } else if (HEX_ONLY_COLOR_HELPERS.has(prop)) {
        helperAliases.set(local, prop);
      }
    }
  }
}

function collectStyleScanBindings(sourceFile: ts.SourceFile): StyleScanBindings {
  const styleSheetNames = new Set<string>(["StyleSheet"]);
  const unistylesNamespaces = new Set<string>();
  const helperAliases = new Map<string, string>();
  const localFunctions = new Map<string, ts.FunctionLikeDeclaration>();
  const localAliases = new Map<string, string>();

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      collectImportBindings(statement, styleSheetNames, unistylesNamespaces, helperAliases);
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      localFunctions.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        collectVariableDeclarationBindings(
          declaration,
          styleSheetNames,
          unistylesNamespaces,
          helperAliases,
          localFunctions,
          localAliases,
        );
      }
    }
  }

  return {
    styleSheetNames,
    unistylesNamespaces,
    helperAliases,
    localFunctions,
    localAliases,
  };
}

function resolveAliasTarget(name: string, aliases: ReadonlyMap<string, string>): string {
  let current = name;
  const seen = new Set<string>();
  while (aliases.has(current) && !seen.has(current)) {
    seen.add(current);
    current = aliases.get(current)!;
  }
  return current;
}

function isStyleSheetCreateCall(
  node: ts.Node,
  bindings: StyleScanBindings,
): node is ts.CallExpression {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  if (node.expression.name.text !== "create") return false;
  const receiver = unwrapExpression(node.expression.expression);
  if (ts.isIdentifier(receiver)) {
    const resolved = resolveAliasTarget(receiver.text, bindings.localAliases);
    return bindings.styleSheetNames.has(resolved);
  }
  if (
    ts.isPropertyAccessExpression(receiver) &&
    ts.isIdentifier(receiver.expression) &&
    bindings.unistylesNamespaces.has(receiver.expression.text) &&
    receiver.name.text === "StyleSheet"
  ) {
    return true;
  }
  return false;
}

function resolveForbiddenHelper(
  expression: ts.Expression,
  bindings: StyleScanBindings,
): string | null {
  const target = unwrapExpression(expression);
  if (ts.isIdentifier(target)) {
    const resolved = resolveAliasTarget(target.text, bindings.localAliases);
    const aliasedImport = bindings.helperAliases.get(resolved);
    if (aliasedImport) return aliasedImport;
    if (HEX_ONLY_COLOR_HELPERS.has(resolved)) return resolved;
    return null;
  }
  if (ts.isPropertyAccessExpression(target)) {
    const prop = target.name.text;
    if (HEX_ONLY_COLOR_HELPERS.has(prop)) return prop;
  }
  return null;
}

function cloneStyleScanBindings(bindings: StyleScanBindings): StyleScanBindings {
  return {
    styleSheetNames: new Set(bindings.styleSheetNames),
    unistylesNamespaces: new Set(bindings.unistylesNamespaces),
    helperAliases: new Map(bindings.helperAliases),
    localFunctions: new Map(bindings.localFunctions),
    localAliases: new Map(bindings.localAliases),
  };
}

function collectScopedStatementBindings(
  statements: readonly ts.Statement[],
  bindings: StyleScanBindings,
): void {
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      clearShadowedBinding(
        statement.name.text,
        bindings.styleSheetNames,
        bindings.unistylesNamespaces,
        bindings.helperAliases,
        bindings.localFunctions,
        bindings.localAliases,
      );
      bindings.localFunctions.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        collectVariableDeclarationBindings(
          declaration,
          bindings.styleSheetNames,
          bindings.unistylesNamespaces,
          bindings.helperAliases,
          bindings.localFunctions,
          bindings.localAliases,
        );
      }
    }
  }
}

function findHexParserCallsInSource(filePath: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const bindings = collectStyleScanBindings(sourceFile);
  const violations: string[] = [];
  const label = path.isAbsolute(filePath) ? path.relative(SOURCE_ROOT, filePath) : filePath;

  function scanNode(
    node: ts.Node,
    activeBindings: StyleScanBindings,
    visitedLocals: Set<string>,
  ): void {
    let nextBindings = activeBindings;
    if (ts.isBlock(node)) {
      nextBindings = cloneStyleScanBindings(activeBindings);
      collectScopedStatementBindings(node.statements, nextBindings);
    }
    if (ts.isCallExpression(node)) {
      const forbidden = resolveForbiddenHelper(node.expression, nextBindings);
      if (forbidden) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        violations.push(`${label}:${line} (${forbidden})`);
      } else {
        const expr = unwrapExpression(node.expression);
        if (ts.isIdentifier(expr)) {
          const resolved = resolveAliasTarget(expr.text, nextBindings.localAliases);
          const localFn = nextBindings.localFunctions.get(resolved);
          if (localFn && !visitedLocals.has(resolved)) {
            visitedLocals.add(resolved);
            scanNode(localFn, nextBindings, visitedLocals);
          }
        }
      }
    }
    ts.forEachChild(node, (child) => scanNode(child, nextBindings, visitedLocals));
  }

  function scanStyleSheetArgument(arg: ts.Expression): void {
    const target = unwrapExpression(arg);
    if (ts.isFunctionLike(target) || ts.isObjectLiteralExpression(target)) {
      scanNode(target, bindings, new Set<string>());
      return;
    }
    if (ts.isIdentifier(target)) {
      const resolved = resolveAliasTarget(target.text, bindings.localAliases);
      const localFn = bindings.localFunctions.get(resolved);
      if (localFn) {
        scanNode(localFn, bindings, new Set<string>([resolved]));
      }
    }
  }

  function visit(node: ts.Node): void {
    if (isStyleSheetCreateCall(node, bindings) && node.arguments[0]) {
      scanStyleSheetArgument(node.arguments[0]);
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

function findHexParserCallsInStyleSheets(filePath: string): string[] {
  if (/\.test\.tsx?$/.test(filePath)) return [];
  const source = readFileSync(filePath, "utf8");
  return findHexParserCallsInSource(filePath, source);
}

describe("Unistyles module scope", () => {
  it("does not materialize style proxies before the persisted theme loads", () => {
    const violations = listSourceFiles(SOURCE_ROOT).flatMap(findEagerModuleStyleReads);

    expect(violations).toEqual([]);
  });

  it("never calls hex-only colour helpers inside StyleSheet.create factories", () => {
    const violations = listSourceFiles(SOURCE_ROOT).flatMap(findHexParserCallsInStyleSheets);

    expect(violations).toEqual([]);
  });

  it("finds hex helpers through aliases, namespaces and local wrappers, but not precomputed tokens", () => {
    const aliasedNamedFactory = `
      import { StyleSheet as SS } from "react-native-unistyles";
      import { hexColorWithAlpha as tint } from "@/utils/color";
      const makeStyles = (theme: any) => ({
        badge: { backgroundColor: tint(theme.colors.accent, 0.12) },
      });
      export const styles = SS.create(makeStyles);
    `;
    expect(findHexParserCallsInSource("synthetic/aliased-factory.ts", aliasedNamedFactory)).toEqual(
      ["synthetic/aliased-factory.ts:5 (hexColorWithAlpha)"],
    );

    const wrappedNamespaceHelper = `
      import * as Unistyles from "react-native-unistyles";
      import * as color from "@/utils/color";
      function solid(theme: any) {
        return color.opaqueHexColor(theme.colors.border);
      }
      export const styles = Unistyles.StyleSheet.create((theme: any) => ({ rule: solid(theme) }));
    `;
    expect(findHexParserCallsInSource("synthetic/wrapped.ts", wrappedNamespaceHelper)).toEqual([
      "synthetic/wrapped.ts:5 (opaqueHexColor)",
    ]);

    const precomputed = `
      import { StyleSheet } from "react-native-unistyles";
      import { hexColorWithAlpha } from "@/utils/color";
      const OUTSIDE = hexColorWithAlpha("#000000", 0.5);
      export const styles = StyleSheet.create((theme: any) => ({
        badge: { backgroundColor: theme.colors.accentSelection, borderColor: OUTSIDE },
      }));
    `;
    expect(findHexParserCallsInSource("synthetic/precomputed.ts", precomputed)).toEqual([]);
  });
});
