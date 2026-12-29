import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { GAME_EXCLUDES } from '../../vite-config/test-files.js';
import { PACKAGE_NAME } from './project-paths.js';

// Vitest walks dot-directories, so without the game config a run also collects unfinished chunks in .boardsmith/worktrees (#298).

export const GAME_VITE_CONFIG_FILE = 'vite.config.ts';

export const GAME_CONFIG_MODULE = `${PACKAGE_NAME}/vite-config`;

export const GAME_VITE_CONFIG = `import { defineGameViteConfig } from '${GAME_CONFIG_MODULE}';

export default defineGameViteConfig();
`;

const GAME_CONFIG_HELPER = 'defineGameViteConfig';

const CONFIG_EXTENSIONS = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'];

export const VITEST_CONFIG_NAMES = ['vitest.config', 'vite.config'].flatMap((base) =>
  CONFIG_EXTENSIONS.map((ext) => `${base}.${ext}`),
);

export async function existingConfigs(projectDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of VITEST_CONFIG_NAMES) {
    if (await fs.stat(join(projectDir, name)).then(() => true, () => false)) found.push(name);
  }
  return found;
}

function parse(text: string): ts.SourceFile {
  return ts.createSourceFile('config.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

export function buildsWithGameConfig(text: string): boolean {
  const source = parse(text);
  const helper = new Set(
    source.statements.flatMap((s) => {
      if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || s.moduleSpecifier.text !== GAME_CONFIG_MODULE) return [];
      const bindings = s.importClause?.isTypeOnly ? undefined : s.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) return [];
      return bindings.elements
        .filter((e) => !e.isTypeOnly && (e.propertyName ?? e.name).text === GAME_CONFIG_HELPER)
        .map((e) => e.name.text);
    }),
  );
  return source.statements.some(
    (s) =>
      ts.isExportAssignment(s) &&
      !s.isExportEquals &&
      ts.isCallExpression(s.expression) &&
      ts.isIdentifier(s.expression.expression) &&
      helper.has(s.expression.expression.text),
  );
}

export async function testRunScopeProblem(projectDir: string): Promise<string | undefined> {
  const [config] = await existingConfigs(projectDir);
  if (config !== undefined && buildsWithGameConfig(await fs.readFile(join(projectDir, config), 'utf-8'))) return undefined;
  const what = config === undefined
    ? `This project has no ${GAME_VITE_CONFIG_FILE}`
    : `${config} does not build its config with ${GAME_CONFIG_HELPER} from '${GAME_CONFIG_MODULE}'`;
  return (
    `${what}, so its test runs would also collect the unfinished chunks under .boardsmith/worktrees/, the agent ` +
    `threads under .worktrees/ and the in-browser smoke test under tests/browser/. A game's ${GAME_VITE_CONFIG_FILE} is ` +
    `this, with any settings of its own passed in, and there is no vitest.config.*:\n${GAME_VITE_CONFIG}` +
    'Run `npx --no-install boardsmith-pipeline doctor --fix` to rewrite it, then run this again.'
  );
}

export async function gameTestRunProblem(projectDir: string): Promise<string | undefined> {
  if (!existsSync(join(projectDir, 'tests'))) {
    return "This project has no tests/ directory, so nothing tests it. Write the game's tests under tests/, then run this again.";
  }
  return testRunScopeProblem(projectDir);
}

const SHIPPED_EXCLUDES = new Set(GAME_EXCLUDES);

const SHIPPED_IMPORT = /^(vite|vitest\/config|@vitejs\/plugin-vue|\.\/vite\.config(\.[cm]?[jt]s)?)$/;

const shippedImport = (statement: ts.Statement) =>
  ts.isImportDeclaration(statement) &&
  statement.importClause !== undefined &&
  ts.isStringLiteral(statement.moduleSpecifier) &&
  SHIPPED_IMPORT.test(statement.moduleSpecifier.text);

const sameText = (node: ts.Node, expected: string) => node.getText().replace(/"/g, "'").replace(/\s/g, '') === expected;

function shipped(path: string, value: ts.Expression): boolean {
  switch (path) {
    case 'plugins':
      return sameText(value, '[vue()]') || sameText(value, '[vue({template:{compilerOptions:{comments:false}}})]');
    case 'resolve':
    case 'test':
      return ts.isObjectLiteralExpression(value);
    case 'resolve.dedupe':
      return sameText(value, "['vue']");
    case 'test.exclude':
      return (
        ts.isArrayLiteralExpression(value) &&
        value.elements.every((e) =>
          ts.isSpreadElement(e) ? sameText(e.expression, 'configDefaults.exclude') : ts.isStringLiteral(e) && SHIPPED_EXCLUDES.has(e.text),
        )
      );
    default:
      return false;
  }
}

// Any other import is named, since replacing the file with GAME_VITE_CONFIG would drop what it brings in.
export function settingNotShipped(text: string): string | undefined {
  const source = parse(text);
  const statement = source.statements.find((s) => !shippedImport(s) && !ts.isExportAssignment(s));
  if (statement) return statement.getText().split('\n')[0];
  let found: string | undefined;
  const visit = (node: ts.Node): void => {
    if (found !== undefined) return;
    if (ts.isObjectLiteralElementLike(node)) {
      if (!ts.isPropertyAssignment(node)) {
        found = node.getText();
        return;
      }
      const path: string[] = [];
      for (let at: ts.Node = node; at !== source; at = at.parent) {
        if (ts.isPropertyAssignment(at)) path.unshift(at.name.getText().replace(/['"]/g, ''));
      }
      if (!shipped(path.join('.'), node.initializer)) {
        found = path.join('.');
        return;
      }
      if (!ts.isObjectLiteralExpression(node.initializer)) return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
