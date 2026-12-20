// Every check here was a failure a real build's test step passed (sotf#29); there is deliberately no flag that skips one.
import { promises as fs } from 'node:fs';
import { readIfExists, readListedText } from '../lib/read-if-exists.js';
import { join, relative, resolve as pathResolve, sep } from 'node:path';
import { styleText } from 'node:util';
import picomatch from 'picomatch';
import {
  claimsInForce,
  extractSection,
  parseSupersededClaims,
  resolveManifestPath,
} from './build-manifest.js';
import {
  DISPATCH_FORMS,
  findDefinedVerbs,
  findNextMoves,
  findRulesExports,
  findDispatchWrappers,
  findFixtureWrappers,
  findStartedFixtures,
  findTestFileDispatchedVerbs,
  findTestBlocks,
  findUnreachableGuards,
  findVerbWrappers,
  type RulesExports,
  type SourceFile,
} from './test-step-ast.js';
import { runMutationCheck, type MutationSummary } from './test-step-mutation.js';
import { scriptRegions } from './test-step-sfc.js';
import { findCodeRun, supportFilesLoaded, type CodeRunContext } from './test-step-code-run.js';
import { findHandBuiltShellContext } from './test-step-shell-context.js';
import { findChunkCommits } from '../lib/chunk-commits.js';
import { blameHeader, gitNames, gitOutput as git, gitSucceeds } from '../lib/git-output.js';
import { chunkMdPath, relChunkMdPath } from '../lib/project-paths.js';
import { assertBareName } from '../lib/user-name.js';
import { mayBeSameOrInside } from '../lib/path-inside.js';
import { GAME_EXCLUDES, SIM_FILE, TEST_FILE, VITEST_EXCLUDES } from '../../vite-config/test-files.js';
import { projectDirOption } from '../lib/user-path.js';

const TEST_STEP_FINDING_KINDS = Object.freeze([
  'spec-manifest-empty',
  'exemption-with-claims',
  'red-not-observed',
  'test-file-missing',
  'guard-in-manifest',
  'sim-in-manifest',
  'guard-runs-code',
  'test-not-in-manifest',
  'claim-not-live',
  'claim-test-missing',
  'claim-uncovered',
  'verb-not-dispatched',
  'unreachable-guard',
  'hand-built-shell-context',
  'suite-not-green',
  'test-not-run',
  'claim-survives-mutation',
  'test-survives-mutation',
] as const);

type TestStepFindingKind = (typeof TEST_STEP_FINDING_KINDS)[number];

export interface TestStepFinding {
  kind: TestStepFindingKind;
  subject: string;
  detail: string;
}

interface SpecManifestRow {
  testFile: string;
  claims: number[];
  redObserved: string;
  regression: boolean;
}

interface SpecManifest {
  rows: SpecManifestRow[];
  exemption?: string;
}

const stripCell = (cell: string | undefined) => (cell ?? '').trim().replace(/^`+|`+$/g, '').trim();

// Real cells carry notes, so only standalone numbers count: 21 (12 superseded by 21) lists 21, and 1-3 is 1, 2 and 3.
function parseClaimsCell(cell: string): number[] {
  const text = cell
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/(?<![\w-])\d+\s*→/g, ' ')
    .replace(/(?<![\w-])(\d+)\s*[-–]\s*(\d+)(?![\w-])/g, (_, from: string, to: string) => {
      const numbers: number[] = [];
      for (let n = Number(from); n <= Number(to); n++) numbers.push(n);
      return ` ${numbers.join(' ')} `;
    });
  return [...text.matchAll(/(?<![\w-])\d+(?![\w-])/g)].map((m) => Number(m[0]));
}

function refuseBadExemption(rows: SpecManifestRow[], exemption: string | undefined): void {
  if (exemption === '') {
    throw new Error(
      'The Spec Manifest\'s exempt row gives no reason. Say why the chunk adds no new game behavior in its ' +
        'second cell: `| exempt | <reason> | n/a |` (build/spec.md "Exemptions").',
    );
  }
  const tested = rows.find((row) => !row.regression);
  if (exemption !== undefined && tested !== undefined) {
    throw new Error(
      `The Spec Manifest marks this chunk exempt but also lists ${tested.testFile}. An exempt row must be the only ` +
        'row besides `none (regression)` rows: remove the exempt row if the chunk has tests of its own, or remove ' +
        'the other rows (build/spec.md "Exemptions").',
    );
  }
}

export function parseSpecManifest(chunkText: string): SpecManifest {
  const body = extractSection(chunkText, '## Spec Manifest');
  if (body === undefined) {
    throw new Error(
      'This CHUNK.md has no `## Spec Manifest` section.\n' +
        'Add it (see templates/CHUNK.template.md) with one row per test file the spec step wrote.',
    );
  }
  const rows: SpecManifestRow[] = [];
  let exemption: string | undefined;
  for (const line of body.replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    if (/^[|\-:\s]+$/.test(trimmed)) continue;
    const cells = trimmed.split('|').slice(1);
    const testFile = stripCell(cells[0]);
    if (/^test file$/i.test(testFile)) continue;
    if (/^exempt\b/i.test(testFile)) {
      exemption = stripCell(cells[1]);
      continue;
    }
    rows.push({
      testFile,
      claims: parseClaimsCell(cells[1] ?? ''),
      redObserved: stripCell(cells[2]).toLowerCase(),
      regression: /^none\s*\(regression\)$/i.test(stripCell(cells[1])),
    });
  }
  refuseBadExemption(rows, exemption);
  return { rows, exemption };
}

const IMPLEMENTATION_FILE = /\.(ts|mts|cts|js|mjs)$/;
const isImplementation = (path: string) =>
  path.startsWith('src/') && IMPLEMENTATION_FILE.test(path) && !/\.(test|spec)\.[a-z]+$/.test(path);
export const isChunkCode = (path: string) => isImplementation(path) || (path.startsWith('src/') && path.endsWith('.vue'));

async function ownedLines(projectDir: string, path: string, owners: ReadonlySet<string>): Promise<Set<number>> {
  const lines = new Set<number>();
  const blame = await git(projectDir, ['blame', '--porcelain', '--', path]);
  for (const line of blame.split('\n')) {
    const header = blameHeader(line);
    if (header && (header.commit === null || owners.has(header.commit))) lines.add(header.line);
  }
  return lines;
}

// By blame, not a diff from the chunk's start, so another chunk's work committed in between is not counted as this one's.
async function addedImplementationLines(
  projectDir: string,
  chunkCommits: ReadonlySet<string>,
): Promise<Map<string, Set<number>>> {
  const touched = new Set<string>();
  // --relative: log and diff name files from the repo root, ls-files from the project; a nested game needs one base.
  const committed = await gitNames(projectDir, ['log', '--no-walk', '--format=', '--name-only', '--relative', ...chunkCommits]);
  const uncommitted = await gitNames(projectDir, ['diff', 'HEAD', '--name-only', '--relative', '--', 'src']);
  for (const path of [...committed, ...uncommitted]) {
    if (isChunkCode(path)) touched.add(path);
  }

  const added = new Map<string, Set<number>>();
  for (const path of [...touched].sort()) {
    try {
      await fs.access(join(projectDir, path));
    } catch {
      continue;
    }
    const lines = await ownedLines(projectDir, path, chunkCommits);
    if (lines.size > 0) added.set(path, lines);
  }
  const untracked = await gitNames(projectDir, ['ls-files', '--others', '--exclude-standard', '--', 'src']);
  for (const path of untracked.filter(isChunkCode)) {
    const text = await fs.readFile(join(projectDir, path), 'utf-8');
    added.set(path, new Set(text.split('\n').map((_, i) => i + 1)));
  }
  return added;
}

async function implementationNow(projectDir: string): Promise<SourceFile[]> {
  const listed = await gitNames(projectDir, ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'src']);
  const files: SourceFile[] = [];
  for (const path of listed.filter(isImplementation)) {
    const text = await readListedText(join(projectDir, path));
    if (text !== undefined) files.push({ path, text });
  }
  return files;
}

async function testSupportSources(projectDir: string): Promise<SourceFile[]> {
  const listed = await gitNames(projectDir, ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'tests']);
  const sources: SourceFile[] = [];
  for (const path of listed.filter((p) => /\.(ts|mts|js|mjs)$/.test(p))) {
    const text = await readListedText(join(projectDir, path));
    if (text !== undefined) sources.push({ path, text });
  }
  return sources;
}

export interface TestStepCheckResult {
  slug: string;
  verbs: string[];
  findings: TestStepFinding[];
  mutation?: MutationSummary;
}

export interface ChunkTestFile {
  path: string;
  absPath: string;
  source: string;
  pin?: boolean;
}

async function readChunk(projectDir: string, slug: string): Promise<string> {
  const text = await readIfExists(chunkMdPath(projectDir, slug), (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) {
    throw new Error(
      `No ${relChunkMdPath(slug)} in ${projectDir}.\n` +
        'Check the chunk slug (it is the directory name under design/chunks/), or pass --project <dir>.',
    );
  }
  return text;
}

interface ChunkClaims {
  inForce: number[];
  superseded: number[];
}

function manifestShapeFindings(manifest: SpecManifest, inForce: number[]): TestStepFinding[] {
  if (manifest.exemption !== undefined && inForce.length > 0) {
    return [{
      kind: 'exemption-with-claims',
      subject: 'Spec Manifest',
      detail:
        `The Spec Manifest marks this chunk exempt ("${manifest.exemption}"), but its Interpretation has ` +
        `claims ${inForce.join(', ')}. A chunk with claims needs a test for each one: replace the ` +
        'exempt row with one row per test file (build/spec.md "Exemptions").',
    }];
  }
  if (manifest.exemption === undefined && manifest.rows.length === 0) {
    return [{
      kind: 'spec-manifest-empty',
      subject: 'Spec Manifest',
      detail:
        'The Spec Manifest has no rows. Add one row per test file the spec step wrote, or a single ' +
        '`| exempt | <reason> | n/a |` row for a chunk with no new game behavior (build/spec.md "Exemptions").',
    }];
  }
  return [];
}

export function ownTestFiles(chunkText: string): string[] | string {
  try {
    const manifest = parseSpecManifest(chunkText);
    const problem = manifestShapeFindings(manifest, claimsInForce(chunkText))[0];
    return problem?.detail ?? manifest.rows.map((row) => row.testFile);
  } catch (error) {
    return (error as Error).message.split('\n')[0];
  }
}

async function readRowFile(projectDir: string, row: SpecManifestRow): Promise<ChunkTestFile | undefined> {
  const absPath = resolveManifestPath(projectDir, row.testFile);
  if (absPath === 'escapes') return undefined;
  const source = await readIfExists(absPath, (p) => fs.readFile(p, 'utf-8'));
  return source === undefined ? undefined : { path: row.testFile, absPath, source };
}

function rowClaimFindings(row: SpecManifestRow, file: ChunkTestFile | undefined, claims: ChunkClaims): TestStepFinding[] {
  const findings: TestStepFinding[] = [];
  const blocks = file ? findTestBlocks(file.source, file.path) : [];
  for (const claim of row.claims.filter((c) => !claims.superseded.includes(c))) {
    if (!claims.inForce.includes(claim)) {
      findings.push({
        kind: 'claim-not-live',
        subject: `claim ${claim} in ${row.testFile}`,
        detail:
          `The Spec Manifest says ${row.testFile} covers claim ${claim}, but the Interpretation has no claim ${claim} ` +
          `(it has ${claims.inForce.join(', ') || 'none'} in force). Fix the row.`,
      });
    } else if (file && !blocks.some((b) => !b.skipped && b.claims.includes(claim))) {
      findings.push({
        kind: 'claim-test-missing',
        subject: `claim ${claim} in ${row.testFile}`,
        detail:
          `The Spec Manifest says ${row.testFile} covers claim ${claim}, but no test in it that runs cites ` +
          `claim ${claim}. Write the test, naming "claim ${claim}" in its title or in a comment directly above it.`,
      });
    }
  }
  return findings;
}

// No code mutant can make a text scan fail, so a guard is never a manifest file nor mutation-tested; the full suite runs it.
const GUARD_TEST_DIR = 'tests/guards/';

function isGuardFile(projectDir: string, testFile: string): boolean {
  const absPath = resolveManifestPath(projectDir, testFile);
  return absPath !== 'escapes' && mayBeSameOrInside(join(projectDir, GUARD_TEST_DIR), absPath);
}

function redFinding(manifest: SpecManifest, row: SpecManifestRow): TestStepFinding | undefined {
  if (pinsEarlierBehaviour(manifest, row)) {
    if (row.redObserved === 'n/a') return undefined;
    return {
      kind: 'red-not-observed',
      subject: row.testFile,
      detail:
        `RED Observed is "${row.redObserved || 'blank'}" for ${row.testFile}, a none (regression) row of an exempt ` +
        'chunk. It pins behaviour an earlier chunk built, so there is no failure to observe before a change: set it to ' +
        'n/a. The mutation check still breaks the game code it runs, so it must be able to fail (build/spec.md "Persistence").',
    };
  }
  if (/^yes\b/.test(row.redObserved)) return undefined;
  return {
    kind: 'red-not-observed',
    subject: row.testFile,
    detail:
      `RED Observed is "${row.redObserved || 'blank'}" for ${row.testFile}. Run its tests before the change ` +
      'that makes them pass (the implementation, for a file the spec step wrote; the fix, for a regression or ' +
      'measurement test build or repair added), see them fail, then set it to yes (build/spec.md "Persistence").',
  };
}

const pinsEarlierBehaviour = (manifest: SpecManifest, row: SpecManifestRow) => manifest.exemption !== undefined && row.regression;

async function manifestRowFindings(
  projectDir: string,
  manifest: SpecManifest,
  claims: ChunkClaims,
): Promise<{ findings: TestStepFinding[]; testFiles: ChunkTestFile[] }> {
  const findings: TestStepFinding[] = [];
  const testFiles: ChunkTestFile[] = [];
  for (const row of manifest.rows) {
    if (isGuardFile(projectDir, row.testFile)) {
      findings.push({
        kind: 'guard-in-manifest',
        subject: row.testFile,
        detail:
          `The Spec Manifest lists ${row.testFile}, a guard test. A guard reads source as text, so no change to the ` +
          "chunk's code can make it fail, and the mutation check would report every test in it. Remove the row: the " +
          `full suite runs ${GUARD_TEST_DIR} on its own. A test that cites a claim belongs in a chunk test file ` +
          'outside that folder (build/spec.md "Tests That Can Fail").',
      });
      continue;
    }
    if (isSimFile(row.testFile)) {
      findings.push({
        kind: 'sim-in-manifest',
        subject: row.testFile,
        detail:
          `The Spec Manifest lists ${row.testFile}, a sim. Only \`boardsmith test --sims\` runs a sim, so the mutation ` +
          "check never runs it and nothing shows it can fail. Remove the row, and pin the claims it lists in the chunk's " +
          'own test file (build/test.md item 4).',
      });
      continue;
    }
    const red = redFinding(manifest, row);
    if (red) findings.push(red);
    const file = await readRowFile(projectDir, row);
    if (file) {
      if (pinsEarlierBehaviour(manifest, row)) file.pin = true;
      testFiles.push(file);
    } else {
      findings.push({
        kind: 'test-file-missing',
        subject: row.testFile,
        detail: `The Spec Manifest names ${row.testFile}, but there is no such file in the project. Restore it or fix the row.`,
      });
    }
    findings.push(...rowClaimFindings(row, file, claims));
  }
  return { findings, testFiles };
}

function uncoveredClaimFindings(manifest: SpecManifest, claims: ChunkClaims): TestStepFinding[] {
  if (manifest.exemption !== undefined || manifest.rows.length === 0) return [];
  return claims.inForce
    .filter((claim) => !manifest.rows.some((r) => r.claims.includes(claim)))
    .map((claim) => ({
      kind: 'claim-uncovered' as const,
      subject: `claim ${claim}`,
      detail: `No Spec Manifest row covers Interpretation claim ${claim}. Write a test for it and list it in the row for its file.`,
    }));
}

interface ChunkChanges {
  added: ReadonlyMap<string, ReadonlySet<number>>;
  commits: ReadonlySet<string>;
}

async function definedVerbs(projectDir: string, chunk?: ChunkChanges): Promise<string[]> {
  const implementation = await implementationNow(projectDir);
  const wrappers = findVerbWrappers(implementation);
  const rules = findRulesExports(implementation);
  const verbs = new Set<string>();
  for (const { path, text } of implementation) {
    const lines = chunk?.added.get(path);
    if (chunk !== undefined && !lines) continue;
    if (wrappers.involved.has(path)) findDefinedVerbs(text, path, wrappers, lines).forEach((v) => verbs.add(v));
    const moves = chunk === undefined ? findNextMoves(text, path, rules) : await nextMovesAdded(projectDir, { path, text }, rules, chunk.commits);
    moves.forEach((v) => verbs.add(v));
  }
  return [...verbs];
}

function movesIn(text: string, path: string, rules: RulesExports): string[] | undefined {
  try {
    return findNextMoves(text, path, rules);
  } catch {
    return undefined;
  }
}

async function textAt(projectDir: string, revision: string, path: string): Promise<string> {
  const spec = `${revision}:./${path}`;
  return (await gitSucceeds(projectDir, ['cat-file', '-e', spec])) ? git(projectDir, ['show', spec]) : '';
}

// The moves at the newest revision up to this one the check can read, so a commit that left them unreadable does not make old moves look new.
async function readableMovesAt(projectDir: string, revision: string, path: string, rules: RulesExports): Promise<string[]> {
  const moves = movesIn(await textAt(projectDir, revision, path), path, rules);
  if (moves) return moves;
  const changes = (await git(projectDir, ['rev-list', revision, '--', path])).split('\n').filter(Boolean);
  for (const at of changes) {
    const earlier = movesIn(await textAt(projectDir, at, path), path, rules);
    if (earlier) return earlier;
  }
  return [];
}

// By the move names each chunk commit added, since one `moves: { a, b }` line or an imported move has no line of its own to blame.
async function nextMovesAdded(projectDir: string, file: SourceFile, rules: RulesExports, commits: ReadonlySet<string>): Promise<string[]> {
  const now = findNextMoves(file.text, file.path, rules);
  if (now.length === 0) return [];
  const added = new Set<string>();
  const steps: Array<[string, Promise<string>]> = [...commits].map((commit) => [`${commit}^`, textAt(projectDir, commit, file.path)]);
  steps.push(['HEAD', Promise.resolve(file.text)]);
  for (const [before, after] of steps) {
    const was = new Set(await readableMovesAt(projectDir, before, file.path, rules));
    for (const name of movesIn(await after, file.path, rules) ?? []) if (!was.has(name)) added.add(name);
  }
  return now.filter((name) => added.has(name));
}

async function dispatchedVerbs(projectDir: string, tests: readonly SourceFile[]): Promise<Set<string>> {
  const support = await testSupportSources(projectDir);
  return findTestFileDispatchedVerbs(tests, support, findDispatchWrappers([...support, ...tests]));
}

export async function undispatchedVerbs(projectDir: string): Promise<{ defined: number; undispatched: string[] }> {
  const verbs = await definedVerbs(projectDir);
  const dispatched = await dispatchedVerbs(projectDir, (await projectScripts(projectDir)).filter((f) => isTestFile(f.path)));
  return { defined: verbs.length, undispatched: verbs.filter((verb) => !dispatched.has(verb)) };
}

export async function unstartedFixtures(projectDir: string, declared: readonly string[]): Promise<string[]> {
  const tests = (await projectScripts(projectDir)).filter((f) => isTestFile(f.path));
  const wrappers = findFixtureWrappers([...(await testSupportSources(projectDir)), ...tests]);
  const started = new Set(tests.flatMap((f) => findStartedFixtures(f.text, f.path, wrappers)));
  return declared.filter((name) => !started.has(name));
}

async function verbFindings(projectDir: string, verbs: string[], testFiles: ChunkTestFile[]): Promise<TestStepFinding[]> {
  const dispatched = await dispatchedVerbs(projectDir, testFiles.map((f) => ({ path: f.path, text: f.source })));
  return verbs
    .filter((verb) => !dispatched.has(verb))
    .map((verb) => ({
      kind: 'verb-not-dispatched' as const,
      subject: verb,
      detail:
        `This chunk adds the verb "${verb}", but none of its test files dispatches it through the engine. ` +
        `Calling the rules function directly skips the engine's checks of who may make it and what may be picked. Add a test that ` +
        `runs it with ${DISPATCH_FORMS}.`,
    }));
}

function unreachableGuardsIn(path: string, text: string, lines: ReadonlySet<number>): Array<{ line: number; text: string }> {
  return scriptRegions(path, text).flatMap((region) => {
    const regionLines = new Set([...lines].map((line) => line - region.firstLine + 1));
    return findUnreachableGuards(region.text, regionLines, path).map((guard) => ({
      line: guard.line + region.firstLine - 1,
      text: guard.text,
    }));
  });
}

async function guardFindings(
  projectDir: string,
  added: ReadonlyMap<string, ReadonlySet<number>>,
): Promise<TestStepFinding[]> {
  const findings: TestStepFinding[] = [];
  for (const [path, lines] of added) {
    const text = await fs.readFile(join(projectDir, path), 'utf-8');
    for (const { line, text: guardText } of unreachableGuardsIn(path, text, lines)) {
      findings.push({
        kind: 'unreachable-guard',
        subject: `${path}:${line}`,
        detail:
          `Line ${line} of ${path} calls a guard unreachable ("${guardText}"). Either let the compiler prove ` +
          'it (assign the value to a variable typed `never`, so a new case fails tsc) and drop the wording, or ' +
          'treat it as reachable: write the error for the person who hits it (what happened and what to do) and ' +
          'add a test that reaches it and asserts that message.',
      });
    }
  }
  return findings;
}

interface ChunkTestScope {
  touched: SourceFile[];
  created: ReadonlySet<string>;
  guards: SourceFile[];
  context: CodeRunContext;
}

const manifestPaths = (projectDir: string, testFiles: ChunkTestFile[]) =>
  new Set(testFiles.map((f) => relative(projectDir, f.absPath).split(sep).join('/')));

export const isSimFile = (path: string) => SIM_FILE.test(path);

const excluded = picomatch([...VITEST_EXCLUDES, ...GAME_EXCLUDES], { dot: true });

export const isTestFile = (path: string) => TEST_FILE.test(path) && !SIM_FILE.test(path) && !excluded(path);

async function projectScripts(projectDir: string): Promise<SourceFile[]> {
  const listed = await gitNames(projectDir, ['ls-files', '--cached', '--others', '--exclude-standard']);
  const scripts: SourceFile[] = [];
  const wanted = (p: string) => /\.[cm]?[jt]sx?$/.test(p) && !/(^|\/)node_modules\//.test(p);
  for (const path of listed.filter(wanted)) {
    const text = await readListedText(join(projectDir, path));
    if (text !== undefined) scripts.push({ path, text });
  }
  return scripts;
}

// Rename detection is off, so a file the chunk moved or rewrote from another counts as created by it (#485).
async function chunkTestScope(
  projectDir: string,
  chunkCommits: ReadonlySet<string>,
  testFiles: ChunkTestFile[],
): Promise<ChunkTestScope> {
  const log = async (...filter: string[]) =>
    gitNames(projectDir, ['log', '--no-walk', '--no-renames', '--format=', '--name-only', '--relative', ...filter, ...chunkCommits]);
  const diff = async (...filter: string[]) =>
    gitNames(projectDir, ['diff', 'HEAD', '--no-renames', '--name-only', '--relative', ...filter]);
  const untracked = await gitNames(projectDir, ['ls-files', '--others', '--exclude-standard']);
  const touched = new Set([...(await log()), ...(await diff()), ...untracked]);
  const created = new Set([...(await log('--diff-filter=A')), ...(await diff('--diff-filter=A')), ...untracked]);

  const scripts = await projectScripts(projectDir);
  const support = scripts.filter((f) => f.path.startsWith('tests/'));
  const text = new Map(scripts.map((f) => [f.path, f.text]));
  const manifest = manifestPaths(projectDir, testFiles);
  const context: CodeRunContext = { text: (path) => text.get(path), wrappers: findDispatchWrappers(support) };
  const loadsChangedSupport = ({ path, text: source }: SourceFile) =>
    [...supportFilesLoaded(source, path, context)].some((loaded) => touched.has(loaded));
  return {
    touched: [
      ...testFiles.map((f) => ({ path: f.path, text: f.source })),
      ...scripts.filter(
        (f) => touched.has(f.path) && !manifest.has(f.path) && (f.path.startsWith('tests/') || isTestFile(f.path)),
      ),
    ],
    created,
    guards: support.filter((f) => f.path.startsWith(GUARD_TEST_DIR) && (touched.has(f.path) || loadsChangedSupport(f))),
    context,
  };
}

function shellContextFindings(scope: ChunkTestScope): TestStepFinding[] {
  return scope.touched.flatMap(({ path, text }) =>
    findHandBuiltShellContext(text, path).map(({ line, key }) => ({
      kind: 'hand-built-shell-context' as const,
      subject: `${path}:${line}`,
      detail:
        `Line ${line} of ${path} provides ${key} by hand, and only one of the two shells (a table's GameShell, a ` +
        "world's WorldShell) provides it. A board that reads it then passes this test and throws in the other " +
        'shell, as a world board once did in play with every test green. Mount with `renderAsSeat`, or pass the ' +
        '`provide` of `tableShellContext(...)` or `worldShellContext(...)` (all from boardsmith/testing): each gives ' +
        'exactly what the real shell gives and refuses a key it does not. Put any value you need to replace in their ' +
        '`provide` option.',
    })),
  );
}

function guardRunsCodeFindings(scope: ChunkTestScope): TestStepFinding[] {
  return scope.guards.flatMap(({ path, text }) => {
    const run = findCodeRun(text, path, scope.context);
    if (run === undefined) return [];
    return [
      {
        kind: 'guard-runs-code' as const,
        subject: `${path}:${run.line}`,
        detail:
          `Line ${run.line} of ${path} ${run.what}. A file under ${GUARD_TEST_DIR} holds scans only (tests that read ` +
          "source as text, with `readFileSync`, an import ending `?raw`, or `import.meta.glob` with `query: '?raw'`): " +
          'it is never mutation-tested, so a test ' +
          'there that runs the game could pass whatever the code does. The one game module a scan may import is ' +
          'literal constants under src/ui/, such as the theme colours a contrast check needs. Move this test to ' +
          "the chunk's own test file and list that file in the Spec Manifest " +
          '(build/spec.md "Tests That Can Fail").',
      },
    ];
  });
}

const UNLISTED_TEST_EXEMPTIONS = Object.freeze([
  /^tests\/examples\/[^/]+\.examples\.test\.ts$/,
  /^design\/chunks\/[^/]+\/evidence\//,
]);

function unlistedTestFindings(scope: ChunkTestScope, projectDir: string, testFiles: ChunkTestFile[]): TestStepFinding[] {
  const manifest = manifestPaths(projectDir, testFiles);
  return scope.touched
    .filter(
      ({ path }) =>
        scope.created.has(path) &&
        isTestFile(path) &&
        !manifest.has(path) &&
        !path.startsWith(GUARD_TEST_DIR) &&
        !UNLISTED_TEST_EXEMPTIONS.some((exempt) => exempt.test(path)),
    )
    .flatMap(({ path, text }) => {
      const run = findCodeRun(text, path, scope.context);
      if (run === undefined) return [];
      return [
        {
          kind: 'test-not-in-manifest' as const,
          subject: path,
          detail:
            `This chunk wrote ${path}, and it runs the game's code (line ${run.line} ${run.what}), but no Spec ` +
            'Manifest row lists it, so the mutation check never runs it and nothing shows its tests can fail. ' +
            `Add a Spec Manifest row for it: \`| ${path} | <the claims it pins, or none> | yes |\`, with yes only once ` +
            'you have seen its tests fail before the change that makes them pass. A test you cannot see fail that ' +
            "way belongs in one of the chunk's existing Spec Manifest files instead. A file that only reads source as " +
            `text belongs under ${GUARD_TEST_DIR} (build/spec.md "Persistence").`,
        },
      ];
    });
}

export async function checkTestStep(
  projectDir: string,
  slug: string,
): Promise<TestStepCheckResult & { testFiles: ChunkTestFile[]; added: Map<string, Set<number>> }> {
  assertBareName('Chunk slug', slug, 'Pass the directory name under design/chunks/, e.g. `auction`.');
  const dir = pathResolve(projectDir);
  const chunkText = await readChunk(dir, slug);
  const claims: ChunkClaims = { inForce: claimsInForce(chunkText), superseded: parseSupersededClaims(chunkText) };
  const manifest = parseSpecManifest(chunkText);
  const chunkCommits = await findChunkCommits(dir, slug);
  const added = await addedImplementationLines(dir, chunkCommits);
  const rows = await manifestRowFindings(dir, manifest, claims);
  const verbs = await definedVerbs(dir, { added, commits: chunkCommits });
  const findings = [
    ...manifestShapeFindings(manifest, claims.inForce),
    ...rows.findings,
    ...uncoveredClaimFindings(manifest, claims),
    ...(await verbFindings(dir, verbs, rows.testFiles)),
    ...(await guardFindings(dir, added)),
  ];
  const scope = await chunkTestScope(dir, chunkCommits, rows.testFiles);
  findings.push(
    ...shellContextFindings(scope),
    ...guardRunsCodeFindings(scope),
    ...unlistedTestFindings(scope, dir, rows.testFiles),
  );
  return { slug, verbs, findings, testFiles: rows.testFiles, added };
}

export async function testStepCheckCommand(
  slug: string,
  options: { project?: string; json?: boolean } = {},
): Promise<void> {
  const dir = projectDirOption(options.project);
  const { testFiles, added, ...staticResult } = await checkTestStep(dir, slug);
  const result: TestStepCheckResult = { ...staticResult };

  if (result.findings.length === 0 && testFiles.length > 0) {
    const liveClaims = claimsInForce(await readChunk(dir, slug));
    const mutation = await runMutationCheck({
      projectDir: dir,
      testFiles,
      added,
      claims: liveClaims,
      log: options.json ? () => {} : (line) => console.error(styleText('dim', line)),
    });
    result.mutation = mutation.summary;
    result.findings.push(...mutation.findings);
  }

  if (result.findings.length > 0) process.exitCode = 1;

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  printReport(result);
}

function printReport(result: TestStepCheckResult): void {
  const verbs = result.verbs.length > 0 ? result.verbs.join(', ') : 'none';
  console.log(`Test step check for chunk "${result.slug}" (verbs added: ${verbs})`);
  if (result.mutation) {
    const m = result.mutation;
    console.log(
      `Mutation: ${m.mutants} mutants of ${m.files} file(s), ${m.killed} made a test fail, ` +
        `${m.survived} changed nothing any test noticed, ${m.timedOut} timed out.`,
    );
  }
  if (result.findings.length === 0) {
    console.log(styleText('green', 'Passed: every claim has a test that can fail, and every verb runs through the engine.'));
    return;
  }
  console.log(styleText('red', `${result.findings.length} finding(s). The test step does not pass until each is fixed:`));
  for (const f of result.findings) {
    console.log(`\n${styleText('bold', `${f.kind}: ${f.subject}`)}\n  ${f.detail}`);
  }
}
