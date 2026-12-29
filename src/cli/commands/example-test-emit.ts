import {
  designChunksDir,
} from '../lib/project-paths.js';
import { promises as fs } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import { styleText } from 'node:util';
import { parse as parseTypeScript } from '@typescript-eslint/parser';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { readLiveSlices } from './rulebook-sources.js';
import { resolveCitedSlices } from './chunk-provenance.js';
import { scanSourceForSandboxViolations, type SandboxViolation } from '../lib/sandbox-scan.js';
import {
  describeUnanchoredExamples,
  findUnanchoredExamples,
  readExampleReplayVerdicts,
  type ExampleReplayRecord,
  type ExampleTranslation,
} from './verify-example-replay.js';
import { projectDirOption } from '../lib/user-path.js';

// no-filesystem and no-nondeterministic are left out: they fire on legitimate tests, which run under vitest, not the executor sandbox.
export const GENERATED_TEST_SANDBOX_RULES = Object.freeze([
  '@boardsmith/engine/no-network',
  '@boardsmith/engine/no-timers',
  '@boardsmith/engine/no-eval',
] as const);

export function scanGeneratedTestCode(code: string, relPath: string): SandboxViolation[] {
  return scanSourceForSandboxViolations(code, relPath, false, GENERATED_TEST_SANDBOX_RULES);
}

// Only a self-contained it/test block works: bare statements in describe() register no test, so vitest reports green and empty (B19).
type TestBlockCheck = { ok: true; count: number } | { ok: false; problem: string };

type TSESTreeNode = {
  type: string;
  [key: string]: unknown;
};

function rootCalleeName(expression: TSESTreeNode): string | null {
  let node: TSESTreeNode = expression;
  while (node.type === 'CallExpression') node = node.callee as TSESTreeNode;
  while (node.type === 'MemberExpression') node = node.object as TSESTreeNode;
  return node.type === 'Identifier' && typeof node.name === 'string' ? node.name : null;
}

function checkTopLevelTestBlock(code: string): TestBlockCheck {
  let ast: { body: TSESTreeNode[] };
  try {
    ast = parseTypeScript(code, { ecmaVersion: 'latest', sourceType: 'module' }) as unknown as {
      body: TSESTreeNode[];
    };
  } catch (err) {
    return { ok: false, problem: `it does not parse as TypeScript (${(err as Error).message})` };
  }

  let count = 0;
  for (const statement of ast.body) {
    if (statement.type !== 'ExpressionStatement') continue;
    const expression = statement.expression as TSESTreeNode;
    if (expression.type !== 'CallExpression') continue;
    const name = rootCalleeName(expression);
    if (name === 'it' || name === 'test') count += 1;
  }

  if (count === 0) {
    return { ok: false, problem: 'it declares no top-level `it(...)` or `test(...)` block' };
  }
  return { ok: true, count };
}

export function generatedTestFilePath(projectDir: string, chunkSlug: string): string {
  if (!chunkSlug || /[\\/]/.test(chunkSlug) || chunkSlug === '..' || chunkSlug === '.') {
    throw new Error(
      `Invalid --chunk slug "${chunkSlug}": must not contain a path separator or "..", and must ` +
        `not be empty.`,
    );
  }
  return join(resolve(projectDir), 'tests', 'examples', `${chunkSlug}.examples.test.ts`);
}

export interface VerifyExampleEmitOptions {
  project?: string;
  chunk?: string;
  json?: boolean;
}

const SINGLE_IMPORT_STATEMENT_RE = /^import\s[^\n;]+;\s*$/;

type TranslatedRecord = ExampleReplayRecord & { translation: ExampleTranslation };

function isTranslatedRecord(record: ExampleReplayRecord): record is TranslatedRecord {
  return record.translation !== undefined;
}

type ParsedNode = { type: string; range: [number, number]; name?: string };
type ParsedSpecifier = ParsedNode & { local: ParsedNode; imported?: ParsedNode; importKind?: 'type' | 'value' };
type ParsedStatement = ParsedNode & {
  importKind?: 'type' | 'value';
  source?: { value: string };
  specifiers?: ParsedSpecifier[];
  attributes?: unknown[];
};

function parseImport(statement: string): ParsedStatement | null {
  if (!SINGLE_IMPORT_STATEMENT_RE.test(statement)) return null;
  try {
    const { body } = parseTypeScript(statement, { range: true, sourceType: 'module' }) as unknown as {
      body: ParsedStatement[];
    };
    const ok = body.length === 1 && ['ImportDeclaration', 'TSImportEqualsDeclaration'].includes(body[0].type);
    return ok ? body[0] : null;
  } catch {
    return null;
  }
}

function parseTranslatedImport(record: TranslatedRecord, imp: string): { statement: string; decl: ParsedStatement } {
  const statement = imp.trim();
  const decl = parseImport(statement);
  if (!decl) {
    throw new Error(
      `Translated import for ${record.slicePath}:${record.lineNumber} is not a single ` +
        `well-formed "import ... ;" statement: ${JSON.stringify(imp)}\n` +
        `Re-dispatch the translator; writing nothing.`,
    );
  }
  return { statement, decl };
}

function isMergeable(decl: ParsedStatement): boolean {
  return decl.type === 'ImportDeclaration' && (decl.specifiers ?? []).length > 0 && (decl.attributes ?? []).length === 0;
}

type ModuleBindings = {
  defaults: Set<string>;
  namespaces: Set<string>;
  named: Map<string, { imported: string; typeOnly: boolean }>;
};

function renderModuleImports(source: string, bindings: ModuleBindings): string[] {
  const from = `from '${stringLiteralSafe(source)}';`;
  const lines = [
    ...[...bindings.defaults].map((local) => `import ${local} ${from}`),
    ...[...bindings.namespaces].map((local) => `import * as ${local} ${from}`),
  ];
  const named = [...bindings.named].sort(([a], [b]) => (a < b ? -1 : 1));
  if (named.length > 0) {
    const allTypes = named.every(([, n]) => n.typeOnly);
    const specifiers = named.map(([local, n]) => {
      const name = n.imported === local ? local : `${n.imported} as ${local}`;
      return n.typeOnly && !allTypes ? `type ${name}` : name;
    });
    lines.push(`import${allTypes ? ' type' : ''} { ${specifiers.join(', ')} } ${from}`);
  }
  return lines;
}

function addBindings(bindings: ModuleBindings, decl: ParsedStatement, statement: string): void {
  for (const s of decl.specifiers ?? []) {
    const local = s.local.name!;
    if (s.type === 'ImportDefaultSpecifier') bindings.defaults.add(local);
    else if (s.type === 'ImportNamespaceSpecifier') bindings.namespaces.add(local);
    else {
      const imported = statement.slice(s.imported!.range[0], s.imported!.range[1]);
      const typeOnly = decl.importKind === 'type' || s.importKind === 'type';
      bindings.named.set(local, { imported, typeOnly: typeOnly && (bindings.named.get(local)?.typeOnly ?? true) });
    }
  }
}

// Imports from one module are merged by the name each binds, or two examples sharing a name give a duplicate identifier (#2088).
function collectHoistedImports(records: readonly TranslatedRecord[]): string[] {
  const verbatim = new Set<string>();
  const modules = new Map<string, ModuleBindings>();
  for (const record of records) {
    for (const imp of record.translation.imports) {
      const { statement, decl } = parseTranslatedImport(record, imp);
      if (!isMergeable(decl)) {
        verbatim.add(statement);
        continue;
      }
      const source = decl.source!.value;
      const bindings = modules.get(source) ?? { defaults: new Set(), namespaces: new Set(), named: new Map() };
      modules.set(source, bindings);
      addBindings(bindings, decl, statement);
    }
  }
  const merged = [...modules].flatMap(([source, bindings]) => renderModuleImports(source, bindings));
  return [...new Set([...verbatim, ...merged])].sort();
}

export interface VerifyExampleEmitResult {
  projectDir: string;
  chunk: string;
  testFilePath: string;
  relTestFilePath: string;
  emittedCount: number;
  testBlockCount: number;
  exemptCount: number;
  chunkExempt: boolean;
}

// A newline in model-supplied text would close the // comment and land the rest as live code, so every comment field goes through here.
function commentSafeLine(text: string): string {
  return text.replace(/\r?\n/g, ' ');
}

function stringLiteralSafe(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
}

function indentCode(code: string, prefix: string): string {
  return code
    .split('\n')
    .map((line) => (line.length > 0 ? `${prefix}${line}` : line))
    .join('\n');
}

function renderCitationComment(record: TranslatedRecord): string[] {
  const lines: string[] = [];
  lines.push(
    `  // ${commentSafeLine(record.slicePath)}:${record.lineNumber} ` +
      `(${commentSafeLine(record.translation.pageCitation)})`,
  );
  const sourceLines = record.translation.sourceText.split('\n');
  lines.push(`  // Source: ${commentSafeLine(sourceLines[0])}`);
  for (const extra of sourceLines.slice(1)) lines.push(`  //         ${commentSafeLine(extra)}`);
  return lines;
}

export function chunkDescribeTitle(chunkSlug: string): string {
  return `${chunkSlug} — worked examples`;
}

function renderExampleTestFile(input: {
  chunkSlug: string;
  citedSlicePaths: string[];
  exempt: ExampleReplayRecord[];
  executable: TranslatedRecord[];
  hoistedImports: string[];
}): string {
  const { chunkSlug, citedSlicePaths, exempt, executable, hoistedImports } = input;
  const lines: string[] = [];

  lines.push('// GENERATED FILE — do not hand-edit. Regenerate with:');
  lines.push(`//   boardsmith-pipeline verify-example-emit --chunk ${commentSafeLine(chunkSlug)}`);
  lines.push(
    '// One example test file per chunk — re-running this command ' +
      "for this chunk regenerates ONLY this file, never another chunk's.",
  );
  lines.push('');
  lines.push(
    `import { describe, it, expect${executable.length > 0 ? ', beforeEach' : ''} } from 'vitest';`,
  );
  for (const imp of hoistedImports) lines.push(imp);
  lines.push('');

  const describeOpen = `describe('${stringLiteralSafe(chunkDescribeTitle(chunkSlug))}', () => {`;

  if (executable.length === 0 && exempt.length === 0) {
    lines.push(
      `// EXEMPT: chunk "${commentSafeLine(chunkSlug)}" cites ${citedSlicePaths.length} ` +
        `rulebook slice(s) (${citedSlicePaths.map(commentSafeLine).join(', ') || 'none'}) and no ` +
        `worked examples were found in any of them — this chunk has no worked examples to test.`,
    );
    lines.push(describeOpen);
    lines.push(
      `  it('names its exemption: no worked examples in this chunk\\'s cited slices', () => {`,
    );
    lines.push('    expect(true).toBe(true);');
    lines.push('  });');
    lines.push('});');
    lines.push('');
    return lines.join('\n');
  }

  lines.push(describeOpen);

  for (const record of exempt) {
    lines.push(
      `  // ${record.verdict.toUpperCase()} — ${commentSafeLine(record.slicePath)}:` +
        `${record.lineNumber}: ${commentSafeLine(record.reason)}`,
    );
    lines.push('');
  }

  // An exempt-only chunk still needs one asserted test, or vitest fails the file with No test found in suite (B19).
  if (executable.length === 0) {
    const unexecutable = exempt.filter((r) => r.verdict === 'unexecutable').length;
    const inconsistent = exempt.filter((r) => r.verdict === 'example-inconsistent').length;
    lines.push(
      `  it('names its exemption: ${exempt.length} worked example(s) in this chunk\\'s cited ` +
        `slices, none executable — ${unexecutable} unexecutable, ${inconsistent} ` +
        `example-inconsistent (each named with its reason above)', () => {`,
    );
    lines.push('    expect(true).toBe(true);');
    lines.push('  });');
    lines.push('');
    lines.push('});');
    lines.push('');
    return lines.join('\n');
  }

  // Titled with exampleId so verify-example-run can read verdicts back; hasAssertions stops an empty test passing as agreement (#826).
  for (const record of executable) {
    lines.push(...renderCitationComment(record));
    lines.push(`  describe('${stringLiteralSafe(record.exampleId)}', () => {`);
    lines.push('    beforeEach(() => {');
    lines.push('      expect.hasAssertions();');
    lines.push('    });');
    lines.push(indentCode(record.translation.testCode, '    '));
    lines.push('  });');
    lines.push('');
  }

  lines.push('});');
  lines.push('');
  return lines.join('\n');
}

export interface ChunkExampleTests {
  testFilePath: string;
  relTestFilePath: string;
  fileText: string;
  executable: TranslatedRecord[];
  exempt: ExampleReplayRecord[];
  testBlockCount: number;
  chunkExempt: boolean;
}

export async function renderChunkExampleTests(
  projectDir: string,
  chunkSlug: string,
): Promise<ChunkExampleTests> {
  const citedSlices = await readChunkCitedSlices(projectDir, chunkSlug);
  const citedSet = new Set(citedSlices.map((s) => s.path));

  const allVerdicts = await readExampleReplayVerdicts(projectDir);
  const records = allVerdicts
    .filter((v) => citedSet.has(v.slicePath))
    .slice()
    .sort((a, b) => a.slicePath.localeCompare(b.slicePath) || a.lineNumber - b.lineNumber);
  assertExamplesAnchored(chunkSlug, records, citedSlices);

  const executable = records.filter(isTranslatedRecord);
  const exempt = records.filter((r) => !isTranslatedRecord(r));

  const hoistedImports = collectHoistedImports(executable);

  const testFilePath = generatedTestFilePath(projectDir, chunkSlug);
  const relTestFilePath = posixRelative(projectDir, testFilePath);
  const snippetTestCount = countTranslatedTests(executable, relTestFilePath);

  const fileText = renderExampleTestFile({
    chunkSlug,
    citedSlicePaths: [...citedSet].sort(),
    exempt,
    executable,
    hoistedImports,
  });

  return {
    testFilePath,
    relTestFilePath,
    fileText,
    executable,
    exempt,
    testBlockCount: executable.length === 0 ? 1 : snippetTestCount,
    chunkExempt: records.length === 0,
  };
}

function assertExamplesAnchored(
  chunkSlug: string,
  records: readonly ExampleReplayRecord[],
  citedSlices: readonly { path: string; text: string }[],
): void {
  const unanchored = findUnanchoredExamples(records, citedSlices);
  if (unanchored.length === 0) return;
  throw new Error(
    [
      `${unanchored.length} worked example(s) chunk "${chunkSlug}" cites no longer sit on the ` +
        `slice line they were recorded on, so no test file was written or run:`,
      ...describeUnanchoredExamples(unanchored),
    ].join('\n'),
  );
}

async function readChunkCitedSlices(
  projectDir: string,
  chunkSlug: string,
): Promise<{ path: string; text: string }[]> {
  const chunksDir = designChunksDir(projectDir);
  const chunkAbs = resolve(chunksDir, chunkSlug);
  const chunkRel = relative(chunksDir, chunkAbs);
  if (chunkRel === '' || chunkRel.startsWith('..') || isAbsolute(chunkRel)) {
    throw new Error(
      `--chunk "${chunkSlug}" resolves outside ${posixRelative(projectDir, chunksDir)}.\n` +
        `Pass a chunk slug relative to the project's chunks directory.`,
    );
  }
  const chunkPath = join(chunksDir, chunkSlug, 'CHUNK.md');
  let chunkText: string;
  try {
    chunkText = await fs.readFile(chunkPath, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `No chunk named "${chunkSlug}" under ${posixRelative(projectDir, chunksDir)} in ${projectDir} ` +
        `(${code ?? 'unknown error'}).\n` +
        `Pass a chunk slug matching a directory under chunks/ that contains a CHUNK.md.`,
    );
  }

  const liveSlices = await readLiveSlices(projectDir);
  const sliceFilenames = liveSlices.map((s) => s.path.slice('rulebook/'.length));
  const cited = new Set(resolveCitedSlices(chunkText, sliceFilenames).resolved);
  return liveSlices.filter((s) => cited.has(s.path));
}

function countTranslatedTests(executable: readonly TranslatedRecord[], relTestFilePath: string): number {
  let testBlockCount = 0;
  for (const record of executable) {
    const { testCode, imports } = record.translation;
    const snippet = [...imports, testCode].join('\n');

    const shape = checkTopLevelTestBlock(snippet);
    if (!shape.ok) {
      throw new Error(
        `Translated test code for ${record.slicePath}:${record.lineNumber} (id ` +
          `"${record.exampleId}") is not a self-contained test: ${shape.problem}.\n` +
          `The emitter renders your code inside a describe() block and never adds a test of its ` +
          `own, so bare statements would run at collect time and register no test — vitest ` +
          `reports "No test found in suite" for a file whose assertions all passed. Return the ` +
          `whole example inside a single self-contained it('...', () => { ... }) block.\n` +
          `Re-dispatch the translator and record its return again; writing nothing.`,
      );
    }

    const violations = scanGeneratedTestCode(snippet, relTestFilePath);
    if (violations.length > 0) {
      const v = violations[0];
      throw new Error(
        `Translated test code for ${record.slicePath}:${record.lineNumber} (id ` +
          `"${record.exampleId}") violates ${v.ruleId} at line ${v.line} of its own translated ` +
          `snippet (imports+code): ${v.message}\nRe-dispatch the translator and record its ` +
          `return again; writing nothing.`,
      );
    }
    testBlockCount += shape.count;
  }
  return testBlockCount;
}

export async function verifyExampleEmitCommand(
  options: VerifyExampleEmitOptions = {},
): Promise<VerifyExampleEmitResult> {
  const projectDir = projectDirOption(options.project);

  if (!options.chunk) {
    throw new Error('verify-example-emit requires --chunk <slug>.');
  }
  const chunkSlug = options.chunk;
  const tests = await renderChunkExampleTests(projectDir, chunkSlug);

  await fs.mkdir(dirname(tests.testFilePath), { recursive: true });
  await atomicWriteFile(tests.testFilePath, tests.fileText);

  const result: VerifyExampleEmitResult = {
    projectDir,
    chunk: chunkSlug,
    testFilePath: tests.testFilePath,
    relTestFilePath: tests.relTestFilePath,
    emittedCount: tests.executable.length,
    testBlockCount: tests.testBlockCount,
    exemptCount: tests.exempt.length,
    chunkExempt: tests.chunkExempt,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(
    styleText('green',
      `✓ Emitted ${result.relTestFilePath} — ${result.testBlockCount} test(s), ` +
        `${result.exemptCount} exempt example(s)${result.chunkExempt ? ' (chunk-wide exemption)' : ''}.`,
    ),
  );
  if (result.emittedCount > 0) {
    console.log(`  Run npx --no-install boardsmith-pipeline verify-example-run --chunk ${chunkSlug} to record their verdicts.`);
  }
  return result;
}
