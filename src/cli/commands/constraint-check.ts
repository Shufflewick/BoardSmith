import { promises as fs } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { styleText } from 'node:util';
import {
  CONSTRAINTS_MD,
  DESIGN_DIR,
  RULINGS_MD,
  designPath,
  readChunkMdIfExists,
  relChunkMdPath,
} from '../lib/project-paths.js';
import { assertBareName } from '../lib/user-name.js';
import { testRunScopeProblem } from '../lib/test-run-scope.js';
import { extractSection, parseRulings, stripHtmlComments } from './build-manifest.js';
import { ENTRY_NUMBER, entryHeadingPattern, malformedEntryHeadings } from '../lib/ledger-entries.js';
import { escapeRegExp } from '../../utils/regexp.js';
import { toolCommand } from '../lib/run-tool.js';
import { shortQuoteProblem } from '../lib/quote-length.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { collectOutput } from '../lib/child-output.js';
import { SIM_FILE } from '../../vite-config/test-files.js';
import { projectDirOption } from '../lib/user-path.js';

const TEMPLATE_HINT =
  'Copy the bs- skills\' templates/CONSTRAINTS.template.md to design/CONSTRAINTS.md and fill it ' +
  'from the constraints lens (build/audit.md).';

const CONSTRAINTS_REVIEW_HEADING = '## Constraints Review';

const VERDICTS = ['held', 'violated', 'not applicable'] as const;
type Verdict = (typeof VERDICTS)[number];

interface HardConstraint {
  id: string;
  quote: string;
  source: string;
  kind: string;
  test: string;
}

interface GrowingStructure {
  id: string;
  state: string;
  growsWith: string;
  chunk: string;
  cap: string;
  measuredBy: string;
  ruling: string;
}

// `ran` matters because vitest skips a named file its config excludes and still exits 0 (#479).
type TestRunResult = { ok: boolean; output: string; ran?: string[] } | { refused: string };

export type TestRunner = (projectDir: string, files: readonly string[]) => Promise<TestRunResult>;

interface ConstraintCheckOptions {
  slug?: string;
  runTests?: TestRunner;
}

interface ConstraintCheckResult {
  constraints: HardConstraint[];
  structures: GrowingStructure[];
  tests: string[];
  refusals: string[];
}

function normalize(text: string): string {
  return text.replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
}

function readEntries(section: string | undefined, prefix: 'C' | 'G'): Array<Record<string, string>> {
  const body = stripHtmlComments(section ?? '');
  const starts = [...body.matchAll(entryHeadingPattern(prefix, '', ENTRY_NUMBER))];
  return starts.map((match, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : body.length;
    const fields: Record<string, string> = { id: `${prefix}${match[1]}` };
    for (const line of body.slice(match.index, end).split('\n')) {
      const field = /^- ([A-Za-z ]+):\s*(.*)$/.exec(line.trim());
      if (field) fields[field[1].toLowerCase()] = field[2].trim();
    }
    return fields;
  });
}

function parseLedger(text: string): { constraints: HardConstraint[]; structures: GrowingStructure[] } {
  const constraints = readEntries(extractSection(text, '## Hard Constraints'), 'C').map((f) => ({
    id: f.id,
    quote: f.quote ?? '',
    source: f.source ?? '',
    kind: (f.kind ?? '').toLowerCase(),
    test: f.test ?? '',
  }));
  const structures = readEntries(extractSection(text, '## Growing Structures'), 'G').map((f) => ({
    id: f.id,
    state: f.state ?? '',
    growsWith: f['grows with'] ?? '',
    chunk: f.chunk ?? '',
    cap: f.cap ?? '',
    measuredBy: f['measured by'] ?? '',
    ruling: f.ruling ?? '',
  }));
  return { constraints, structures };
}

const RULES_FILE = 'AGENTS.md';
const OLD_RULES_FILE = 'CLAUDE.md';

// Lower-cased because a game on macOS or Windows reads claude.md as CLAUDE.md.
const sourceIs = (source: string, file: string): boolean => posix.normalize(source).toLowerCase() === file.toLowerCase();

function hardRulesSection(text: string | undefined): { heading: string; bullets: string[] } | undefined {
  if (text === undefined) return undefined;
  const heading = /^#{1,3} Hard (constraints|rules)\b.*$/im.exec(text);
  if (!heading) return undefined;
  const rest = text.slice(heading.index + heading[0].length);
  const next = /^#{1,3} /m.exec(rest);
  const lines = stripHtmlComments(next ? rest.slice(0, next.index) : rest).split('\n');
  const bullets: string[] = [];
  for (const line of lines) {
    if (/^[-*] /.test(line)) bullets.push(line.slice(2));
    else if (/^\s+\S/.test(line) && bullets.length) bullets[bullets.length - 1] += ` ${line.trim()}`;
  }
  return { heading: heading[0].trim(), bullets: bullets.map(normalize) };
}

async function fileMentions(projectDir: string, file: string, identifier: string): Promise<boolean | undefined> {
  const text = await readIfExists(join(projectDir, file), (path) => fs.readFile(path, 'utf-8'));
  if (text === undefined) return undefined;
  return new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(identifier)}($|[^A-Za-z0-9_$])`).test(text);
}

function quoteRefusal(c: HardConstraint, source: string | undefined): string | undefined {
  if (source === undefined) {
    return `${c.id} quotes ${c.source}, which does not exist. Give the file it is quoted from, relative to the project root.`;
  }
  const quote = normalize(c.quote);
  const short = shortQuoteProblem(quote);
  if (short !== undefined) return `${c.id}'s quote "${quote}" ${short}. Quote the whole constraint from ${c.source}.`;
  if (normalize(source).includes(quote)) return undefined;
  return `${c.id}'s quote "${c.quote}" is not in ${c.source}. Copy the constraint's exact words from ${c.source}.`;
}

// A sim runs only on request (#1494), so a measurement named as one would never run in a gate (#1501).
function simMeasurementRefusal(name: string, file: string): string | undefined {
  if (!SIM_FILE.test(file)) return undefined;
  return (
    `${name} is measured by ${file}, a sim. A measurement must be a unit test: keep the budget run as a sim ` +
    'and measure the cap with a smaller test.'
  );
}

async function kindRefusal(projectDir: string, c: HardConstraint): Promise<string | undefined> {
  if (c.kind === 'reviewed') return undefined;
  if (c.kind !== 'measured') {
    return `${c.id} has Kind "${c.kind}". Use "measured" (a test proves it) or "reviewed" (the constraints lens judges it).`;
  }
  if (!c.test) return `${c.id} is measured but names no "- Test:". Name the test file that proves it.`;
  const sim = simMeasurementRefusal(c.id, c.test);
  if (sim) return sim;
  if ((await readIfExists(join(projectDir, c.test), (path) => fs.readFile(path, 'utf-8'))) !== undefined) return undefined;
  return `${c.id} is measured by ${c.test}, which does not exist. Write the test, or fix the path.`;
}

async function constraintRefusals(projectDir: string, constraints: HardConstraint[]): Promise<string[]> {
  const refusals: Array<string | undefined> = [];
  for (const c of constraints) {
    if (!c.quote || !c.source) {
      refusals.push(`${c.id} needs both "- Quote:" and "- Source:" lines in design/${CONSTRAINTS_MD}.`);
    } else if (sourceIs(c.source, OLD_RULES_FILE)) {
      refusals.push(
        `${c.id} quotes ${OLD_RULES_FILE}, and a game's hard rules live in ${RULES_FILE}. Move the rule to ` +
          `${RULES_FILE}'s hard rules section and write "- Source: ${RULES_FILE}" in design/${CONSTRAINTS_MD}.`,
      );
    } else {
      refusals.push(quoteRefusal(c, await readIfExists(join(projectDir, c.source), (path) => fs.readFile(path, 'utf-8'))));
    }
    refusals.push(await kindRefusal(projectDir, c));
  }
  return refusals.filter((r): r is string => r !== undefined);
}

function coverageRefusals(agentsMd: string | undefined, constraints: HardConstraint[]): string[] {
  const quotes = constraints
    .filter((c) => sourceIs(c.source, RULES_FILE) && c.quote)
    .map((c) => normalize(c.quote));
  return (hardRulesSection(agentsMd)?.bullets ?? [])
    .filter((bullet) => !quotes.some((q) => q.includes(bullet)))
    .map(
      (bullet) =>
        `${RULES_FILE} states the hard constraint "${bullet}", and no entry in design/${CONSTRAINTS_MD} ` +
        `quotes it whole. Add a "### C<n>" entry quoting the whole bullet, so the constraints lens checks every chunk against it.`,
    );
}

function oldRulesFileRefusals(claudeMd: string | undefined): string[] {
  const section = hardRulesSection(claudeMd);
  if (!section?.bullets.length) return [];
  return [
    `${OLD_RULES_FILE} has a "${section.heading}" section with ${section.bullets.length} rule(s), and a game's hard ` +
      `rules live in ${RULES_FILE}, which every agent harness reads. Move the section to ${RULES_FILE}, leave ` +
      `"@${RULES_FILE}" in ${OLD_RULES_FILE} so Claude Code still reads it, and change every "- Source: ${OLD_RULES_FILE}" ` +
      `in design/${CONSTRAINTS_MD} to "- Source: ${RULES_FILE}".`,
  ];
}

function malformedHeadingRefusals(text: string): string[] {
  return (['C', 'G'] as const).flatMap((kind) =>
    malformedEntryHeadings(text, kind, '').map(
      ({ line, heading, expected }) =>
        `design/${CONSTRAINTS_MD} line ${line}, "${heading}", is not an entry heading constraint-check can read, ` +
        `so the entry goes unchecked. Write it as "${expected}" at the start of the line, with a number for <n> and nothing after it.`,
    ),
  );
}

function duplicateIdRefusals(entries: ReadonlyArray<{ id: string }>): string[] {
  const counts = new Map<string, number>();
  for (const { id } of entries) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(
      ([id, count]) =>
        `${id} is used by ${count} entries in design/${CONSTRAINTS_MD}. Keep the first, give each later ` +
        'one the next unused id, and update every citation that meant it.',
    );
}

async function rulingNumbers(projectDir: string): Promise<Set<string>> {
  const text = stripHtmlComments((await readIfExists(designPath(projectDir, RULINGS_MD), (path) => fs.readFile(path, 'utf-8'))) ?? '');
  return new Set(parseRulings(text).map((r) => `Ruling ${r.id}`));
}

async function capRefusals(projectDir: string, g: GrowingStructure, name: string): Promise<string[]> {
  const cap = /^([A-Za-z_$][\w$.]*) in (\S+)$/.exec(g.cap);
  if (!cap) {
    return [`${name} has "- Cap: ${g.cap}". Write it as "<CONSTANT> in <file>", naming the constant the code enforces and the file enforcing it.`];
  }
  const [, identifier, file] = cap;
  const refusals: string[] = [];
  const enforced = await fileMentions(projectDir, file, identifier);
  if (enforced !== true) {
    refusals.push(
      `${name}'s cap ${identifier} is not in ${file}${enforced === undefined ? ' (the file does not exist)' : ''}. ` +
        'A cap only counts where the code enforces it.',
    );
  }
  if (!g.measuredBy) {
    refusals.push(
      `${name} has a cap but no "- Measured by:" test. Name a test that fills it to ${identifier} at the ` +
        'declared maximum population, with every per-seat list full, and checks the size budget.',
    );
    return refusals;
  }
  const sim = simMeasurementRefusal(name, g.measuredBy);
  if (sim) return [...refusals, sim];
  const measured = await fileMentions(projectDir, g.measuredBy, identifier);
  if (measured === undefined) {
    refusals.push(`${name} is measured by ${g.measuredBy}, which does not exist. Write the test, or fix the path.`);
  } else if (!measured) {
    refusals.push(
      `${name} is measured by ${g.measuredBy}, which never uses ${identifier}. Measure at the cap the code ` +
        'enforces, not at a count chosen for the test.',
    );
  }
  return refusals;
}

function rulingRefusal(g: GrowingStructure, name: string, rulings: Set<string>): string[] {
  if (rulings.has(g.ruling)) return [];
  return [
    `${name} cites "${g.ruling}", which is not a ruling in design/${RULINGS_MD}. Only a recorded ` +
      'designer ruling lets a structure grow without a cap; put the question to the designer (build/ask.md).',
  ];
}

function uncappedRefusal(g: GrowingStructure, name: string): string[] {
  return [
    `${name} grows with ${g.growsWith || 'play'} and has no cap. Enforce a cap in code and add ` +
      '"- Cap: <CONSTANT> in <file>" with a "- Measured by:" test, or ask the designer (build/ask.md) and ' +
      'cite their decision as "- Ruling: Ruling <n>".',
  ];
}

async function boundRefusals(projectDir: string, g: GrowingStructure, name: string, rulings: Set<string>): Promise<string[]> {
  if (g.cap && g.ruling) return [`${name} names both a cap and a ruling. Keep the one that holds.`];
  if (g.cap) return capRefusals(projectDir, g, name);
  if (g.ruling) return rulingRefusal(g, name, rulings);
  return uncappedRefusal(g, name);
}

async function structureRefusals(projectDir: string, structures: GrowingStructure[]): Promise<string[]> {
  const rulings = await rulingNumbers(projectDir);
  const refusals: string[] = [];
  for (const g of structures) {
    const name = `${g.id} (${g.state || 'no "- State:" given'})`;
    if (!g.state || !g.growsWith || !g.chunk) {
      refusals.push(`${name} needs "- State:", "- Grows with:" and "- Chunk:" lines in design/${CONSTRAINTS_MD}.`);
    }
    refusals.push(...(await boundRefusals(projectDir, g, name, rulings)));
  }
  return refusals;
}

interface ReviewVerdict {
  verdict: string;
  citation: string;
}

function parseVerdicts(section: string): Map<string, ReviewVerdict> {
  const verdicts = new Map<string, ReviewVerdict>();
  for (const line of stripHtmlComments(section).split('\n')) {
    const m = new RegExp(`^- (C${ENTRY_NUMBER}):\\s*([a-z ]+?)\\.\\s*(.*)$`, 'i').exec(line.trim());
    if (m) verdicts.set(m[1], { verdict: m[2].toLowerCase(), citation: m[3].trim() });
  }
  return verdicts;
}

function verdictRefusal(rel: string, c: HardConstraint, v: ReviewVerdict | undefined): string | undefined {
  if (!v) {
    return `design/${rel} has no constraints-review verdict for ${c.id} ("${c.quote}"). Write "- ${c.id}: held. <citation>", or "not applicable" or "violated".`;
  }
  if (!VERDICTS.includes(v.verdict as Verdict)) {
    return `design/${rel} gives ${c.id} the verdict "${v.verdict}". Use one of: ${VERDICTS.join(', ')}.`;
  }
  if (v.verdict === 'violated') {
    return `design/${rel} records ${c.id} as violated: ${v.citation || 'no citation given'}. Repair it, or take it to the designer as a question (build/ask.md).`;
  }
  if (v.citation) return undefined;
  return `design/${rel}'s verdict for ${c.id} has no citation. Name the file and line, or the test, that shows it.`;
}

async function reviewRefusals(projectDir: string, slug: string, constraints: HardConstraint[]): Promise<string[]> {
  const rel = relChunkMdPath(slug);
  const text = await readChunkMdIfExists(projectDir, slug);
  if (text === undefined) return [`No CHUNK.md at design/${rel}. Check the slug.`];
  const section = extractSection(text, CONSTRAINTS_REVIEW_HEADING);
  if (section === undefined && constraints.length) {
    return [`design/${rel} has no "${CONSTRAINTS_REVIEW_HEADING}" section. The audit step writes it from the constraints lens.`];
  }
  const verdicts = parseVerdicts(section ?? '');
  return constraints
    .map((c) => verdictRefusal(rel, c, verdicts.get(c.id)))
    .filter((r): r is string => r !== undefined);
}

// Refuses a config not built with defineGameViteConfig, since that is what keeps chunk worktrees out of the run.
export const runVitest: TestRunner = async (projectDir, files) => {
  const problem = await testRunScopeProblem(projectDir);
  if (problem !== undefined) return { refused: problem };
  const reportDir = await fs.mkdtemp(join(tmpdir(), 'boardsmith-constraint-run-'));
  const reportPath = join(reportDir, 'report.json');
  try {
    // Not runVitestRecorded, which prints to the terminal: this output goes back to the caller, and the JSON report says which files ran.
    const args = ['run', '--reporter=default', '--reporter=json', `--outputFile.json=${reportPath}`, ...files];
    let vitest: { command: string; commandArgs: string[] };
    try {
      vitest = toolCommand('vitest', args, projectDir);
    } catch (error) {
      return { refused: (error as Error).message };
    }
    const { ok, output } = await new Promise<{ ok: boolean; output: string }>((done) => {
      const child = spawn(vitest.command, vitest.commandArgs, { cwd: projectDir });
      const text = collectOutput(child);
      child.on('error', (error) => done({ ok: false, output: error.message }));
      child.on('close', (code) => done({ ok: code === 0, output: text() }));
    });
    const reportText = await readIfExists(reportPath, (path) => fs.readFile(path, 'utf-8'));
    return { ok, output, ran: testFilesInReport(reportText, await fs.realpath(projectDir)) };
  } finally {
    await fs.rm(reportDir, { recursive: true, force: true });
  }
};

export function testFilesInReport(text: string | undefined, root: string): string[] | undefined {
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const results = (parsed as { testResults?: unknown } | null)?.testResults;
  if (!Array.isArray(results) || !results.every((r) => typeof (r as { name?: unknown })?.name === 'string')) return undefined;
  return results.map((r: { name: string }) => posixRelative(root, r.name));
}

export function unranTestsProblem(ran: string[] | undefined, tests: readonly string[]): [string, string] | undefined {
  if (ran === undefined) {
    return [
      'cannot be confirmed',
      `vitest's JSON report, which names the test files it ran, is missing or unreadable, so the run does not show they ran. ` +
        `Run them by hand to see why vitest wrote no report.`,
    ];
  }
  const ranSet = new Set(ran.map((f) => posix.normalize(f)));
  const missing = tests.filter((t) => !ranSet.has(posix.normalize(t)));
  if (missing.length === 0) return undefined;
  const they = missing.length === 1 ? 'it' : 'them';
  return [
    'did not all run',
    `${missing.join(', ')} did not run: the project's vitest config excludes ${they}, or does not include ${they}, ` +
      `so the run proves nothing about ${they}. Fix the config's test include or exclude, or the path.`,
  ];
}

function tail(output: string, lines = 25): string {
  return output.trimEnd().split('\n').slice(-lines).join('\n');
}

export async function checkConstraints(
  projectDir: string,
  options: ConstraintCheckOptions = {},
): Promise<ConstraintCheckResult> {
  const dir = resolve(projectDir);
  const text = await readIfExists(designPath(dir, CONSTRAINTS_MD), (path) => fs.readFile(path, 'utf-8'));
  if (text === undefined) {
    return {
      constraints: [],
      structures: [],
      tests: [],
      refusals: [`This project has no ${DESIGN_DIR}/${CONSTRAINTS_MD}, so nothing records its hard constraints or what grows. ${TEMPLATE_HINT}`],
    };
  }
  const { constraints, structures } = parseLedger(text);
  const refusals = [
    ...malformedHeadingRefusals(text),
    ...duplicateIdRefusals([...constraints, ...structures]),
    ...oldRulesFileRefusals(await readIfExists(join(dir, OLD_RULES_FILE), (path) => fs.readFile(path, 'utf-8'))),
    ...coverageRefusals(await readIfExists(join(dir, RULES_FILE), (path) => fs.readFile(path, 'utf-8')), constraints),
    ...(await constraintRefusals(dir, constraints)),
    ...(await structureRefusals(dir, structures)),
    ...(options.slug === undefined ? [] : await reviewRefusals(dir, options.slug, constraints)),
  ];
  const tests = [
    ...new Set([
      ...constraints.filter((c) => c.kind === 'measured' && c.test).map((c) => c.test),
      ...structures.filter((g) => g.cap && g.measuredBy).map((g) => g.measuredBy),
    ]),
  ];
  if (options.runTests && refusals.length === 0 && tests.length) {
    const run = await options.runTests(dir, tests);
    if ('refused' in run) {
      refusals.push(run.refused);
    } else if (!run.ok) {
      refusals.push(`The constraint tests failed (${tests.join(', ')}). A measured constraint does not hold:\n${tail(run.output)}`);
    } else {
      const unran = unranTestsProblem(run.ran, tests);
      if (unran) refusals.push(`The constraint tests ${unran[0]}, so no measured constraint is shown to hold: ${unran[1]}`);
    }
  }
  return { constraints, structures, tests, refusals };
}

function slugProblem(slug: string | undefined): string | undefined {
  if (slug === undefined) return undefined;
  try {
    assertBareName('<slug>', slug, 'Pass the slug of a chunk in this project: a directory under design/chunks/ holding a CHUNK.md.');
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

function report(result: ConstraintCheckResult, slug: string | undefined, json: boolean | undefined): void {
  const ok = result.refusals.length === 0;
  if (json) {
    console.log(JSON.stringify({ slug: slug ?? null, ok, ...result }, null, 2));
    return;
  }
  if (!ok) {
    console.error(styleText('red', `${result.refusals.length} constraint problem(s):`));
    for (const refusal of result.refusals) console.error(`  • ${refusal}`);
    return;
  }
  const tests = result.tests.length ? `; ${result.tests.length} measurement test file(s) passed.` : '.';
  console.log(
    styleText('green', `✓ ${result.constraints.length} hard constraint(s) and ${result.structures.length} growing structure(s) hold${tests}`),
  );
}

export async function constraintCheckCommand(
  slug: string | undefined,
  options: { project?: string; json?: boolean; runTests?: TestRunner } = {},
): Promise<void> {
  const problem = slugProblem(slug);
  if (problem !== undefined) {
    console.error(styleText('red', problem));
    process.exitCode = 1;
    return;
  }
  const projectDir = projectDirOption(options.project);
  const result = await checkConstraints(projectDir, { slug, runTests: options.runTests ?? runVitest });
  report(result, slug, options.json);
  if (result.refusals.length) process.exitCode = 1;
}
