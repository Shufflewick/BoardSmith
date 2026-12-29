import ts from 'typescript';
import { GAME_CONFIG_MODULE } from './test-run-scope.js';

// Any edit beyond which files run (an alias, a mocking setup file) can make a test pass without its code, so it voids the sign-off (#479).
export function onlyTestCollectionChanged(before: string, after: string): boolean {
  const a = tokensOutsideCollection(before);
  const b = tokensOutsideCollection(after);
  return a !== undefined && b !== undefined && a.length === b.length && a.every((token, i) => token === b[i]);
}

const COLLECTION_KEYS = new Set(['include', 'exclude']);

const CONFIG_MODULES = new Set(['vitest/config', 'vite', GAME_CONFIG_MODULE]);
const CONFIG_HELPERS = new Set(['defineConfig', 'mergeConfig', 'defineProject', 'defineGameViteConfig']);

function keyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

const BINDING_KINDS = new Set([
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.ImportClause,
  ts.SyntaxKind.NamespaceImport,
  ts.SyntaxKind.ImportSpecifier,
]);

function declarationCounts(source: ts.SourceFile): Map<string, number> {
  const declared = new Map<string, number>();
  const visit = (node: ts.Node): void => {
    const name = (node as { name?: ts.Node }).name;
    if (name && ts.isIdentifier(name) && BINDING_KINDS.has(node.kind)) declared.set(name.text, (declared.get(name.text) ?? 0) + 1);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return declared;
}

function configModuleImports(statement: ts.Statement): Array<[string, string]> {
  if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
  const bindings = statement.importClause?.namedBindings;
  if (!CONFIG_MODULES.has(statement.moduleSpecifier.text) || statement.importClause?.isTypeOnly) return [];
  if (!bindings || !ts.isNamedImports(bindings)) return [];
  return bindings.elements.filter((e) => !e.isTypeOnly).map((e) => [e.name.text, (e.propertyName ?? e.name).text]);
}

function trustedImports(source: ts.SourceFile): Map<string, string> {
  const declared = declarationCounts(source);
  return new Map(source.statements.flatMap(configModuleImports).filter(([local]) => declared.get(local) === 1));
}

function isConfigObject(object: ts.ObjectLiteralExpression, imports: Map<string, string>): boolean {
  const parent = object.parent;
  if (ts.isExportAssignment(parent)) return !parent.isExportEquals;
  return (
    ts.isCallExpression(parent) &&
    parent.arguments.includes(object) &&
    ts.isIdentifier(parent.expression) &&
    CONFIG_HELPERS.has(imports.get(parent.expression.text) ?? '')
  );
}

function isVitestDefaultList(node: ts.Expression, imports: Map<string, string>): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    COLLECTION_KEYS.has(node.name.text) &&
    ts.isIdentifier(node.expression) &&
    imports.get(node.expression.text) === 'configDefaults'
  );
}

function isPlainList(value: ts.Expression, imports: Map<string, string>): boolean {
  return (
    ts.isArrayLiteralExpression(value) &&
    value.elements.every(
      (e) =>
        ts.isStringLiteral(e) ||
        ts.isNoSubstitutionTemplateLiteral(e) ||
        (ts.isSpreadElement(e) && isVitestDefaultList(e.expression, imports)),
    )
  );
}

function collectionProperties(source: ts.SourceFile): Set<ts.Node> | undefined {
  const imports = trustedImports(source);
  const found = new Set<ts.Node>();
  let plain = true;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && COLLECTION_KEYS.has(keyName(node.name) ?? '')) {
      const test = node.parent.parent;
      if (
        ts.isPropertyAssignment(test) &&
        keyName(test.name) === 'test' &&
        ts.isObjectLiteralExpression(test.parent) &&
        isConfigObject(test.parent, imports)
      ) {
        found.add(node);
        if (!isPlainList(node.initializer, imports)) plain = false;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return plain ? found : undefined;
}

// Tree shape, not tokens alone: a line break can change statements without changing a token (a\n++b is a; ++b).
function tokensOutsideCollection(text: string): string[] | undefined {
  // transpileModule reports parse errors through the public API; createSourceFile keeps them internal.
  const { diagnostics } = ts.transpileModule(text, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.Latest } });
  if (diagnostics?.length) return undefined;
  const source = ts.createSourceFile('vitest.config.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const removed = collectionProperties(source);
  if (removed === undefined) return undefined;
  const tokens: string[] = [];
  const emit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    const children = ts.isObjectLiteralExpression(node)
      ? node.properties.filter((p) => !removed.has(p))
      : node.getChildren(source);
    if (children.length === 0 && !ts.isObjectLiteralExpression(node)) {
      if (node.kind !== ts.SyntaxKind.EndOfFileToken) tokens.push(node.getText(source));
      return;
    }
    tokens.push(`(${ts.SyntaxKind[node.kind]}`);
    children.forEach(emit);
    tokens.push(')');
  };
  emit(source);
  return tokens;
}
