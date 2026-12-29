import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { styleText } from 'node:util';
import ora from 'ora';
import { scanSandboxViolations } from '../lib/sandbox-scan.js';
import { listFiles } from '../lib/source-files.js';
import {
  findUnknownKeysIn,
  paletteBackendProblem,
  unknownKeyMessages,
  ALLOWED_PLATFORM_KEYS,
  ALLOWED_PLATFORM_ID_KEYS,
  ASSET_PATH_KEYS,
  GAME_BACKENDS,
} from '../lib/config-schema.js';
import { agentsBlockProblems, readProjectConfig } from '../lib/agent-roles.js';
import { coverArtProblems } from '../lib/cover-art.js';
import { mutationBlockProblems } from '../lib/mutation-budget.js';
import {
  MAX_TABLE_RULES_ENCODED_BYTES,
  MAX_UPLOAD_ZIP_BYTES,
  describeTableRulesViolation,
  describeTableRulesWarning,
  describeUncompressedViolations,
  describeZipSizeViolation,
  encodedRulesBytes,
} from '../lib/bundle-limits.js';
import { readDistDir, createZip, formatBytes } from '../lib/zip.js';
import { realtimePagePath, requireGameProject, resolveRulesDir, UI_ENTRY } from '../lib/game-project.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { runToolCapturingStdout } from '../lib/run-tool.js';
import { runVueTsc } from '../lib/vue-tsc.js';
import { resolveRealtimeMode } from '../lib/realtime-mode.js';
import { firstTurnTipProblem } from '../../stepped/manifest.js';
import { realtimeCapabilityProblems } from '../lib/realtime-capabilities.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';
import { realtimeSmokeProblems, SMOKE_STEPS } from '../lib/realtime-smoke.js';
import { ENGINE_CONTRACT, RULES_WIRE_MEMBERS } from '../../contract/index.js';
import type { GameRules } from '../../stepped/index.js';
import { engineChangeHint } from '../lib/engine-changes.js';
import { isRecord } from '../../utils/is-record.js';
import { getProjectContext } from '../lib/project-context.js';
import { posixRelative } from '../lib/posix-path.js';
import { SIM_MODE } from '../../vite-config/test-files.js';

interface ValidationResult {
  name: string;
  passed: boolean;
  message: string;
  details?: string[];
  // Only 'warning' is advisory, so a new check blocks unless it opts in.
  severity?: 'error' | 'warning';
}

export function hasBlockingFailure(results: ValidationResult[]): boolean {
  return results.some((r) => !r.passed && r.severity !== 'warning');
}

export interface TypeCheckRun {
  result: ValidationResult;
  programFiles: string[];
  compilerReport: string[];
}

type ProjectConfig = Record<string, unknown>;

// A boardsmith/stepped game, table or world, is played and checked the same way; a real-time game has no server rules.
type ValidatedBackend = 'stepped' | 'realtime';

interface ValidationRun {
  results: ValidationResult[];
  guidance: ValidatedBackend;
}

async function runValidation(
  projectDir: string,
  command: string,
  options: { typeCheck?: TypeCheckRun },
): Promise<ValidationRun> {
  // The real path, as a shell's working directory is, so paths vue-tsc and vitest report compare equal to paths built from it.
  const cwd = realpathSync(projectDir);
  const results: ValidationResult[] = [];

  requireGameProject(cwd);
  const config: ProjectConfig = await readProjectConfig(cwd, { command, purpose: 'validate the game' });
  const realtime = resolveRealtimeMode(config);
  const backend: ValidatedBackend = realtime ? 'realtime' : 'stepped';

  results.push(validateMetadata(config, backend === 'stepped'));

  const typeCheck = options.typeCheck ?? (await typeCheckProject(cwd));
  results.push(typeCheck.result);

  results.push(await validateTestTypeCoverage(cwd, typeCheck.programFiles));

  results.push(await validateSecurity(cwd, realtime));

  results.push(await validateAssetPaths(cwd, config));

  results.push(await validateCoverArt(cwd, config));

  results.push(await validateBundleSize(cwd, backend));

  results.push(await validateRequiredFiles(cwd, backend, config));
  results.push(...(backend === 'realtime' ? await validateRealtimeRules(cwd, config) : await validateSteppedRules(cwd, config)));

  return { results, guidance: backend };
}

// A boardsmith/stepped game's manifest comes from its rules, and its rules.js must fit the host; its other checks run in `boardsmith test`.
async function validateSteppedRules(cwd: string, config: ProjectConfig): Promise<ValidationResult[]> {
  const { configuredSteppedGame } = await import('../lib/stepped-game.js');
  const { deriveSteppedManifest } = await import('./build.js');
  const { buildSteppedBundle } = await import('./game-runtime.js');
  let game: GameRules<unknown>;
  try {
    game = await configuredSteppedGame(cwd, config, 'validate');
  } catch (error) {
    return [{ name: 'Rules', passed: false, message: 'The rules did not load, so they could not be checked', details: [(error as Error).message] }];
  }
  let manifest: ValidationResult = { name: 'Manifest', passed: true, message: '' };
  try {
    deriveSteppedManifest(config, game);
  } catch (error) {
    manifest = { name: 'Manifest', passed: false, message: 'The manifest cannot be derived from the rules', details: [(error as Error).message] };
  }
  try {
    const code = await withCommandBuildDir(cwd, 'validate', (tempDir) =>
      buildSteppedBundle({ rulesPath: resolveRulesDir(cwd, config), tempDir, context: getProjectContext(cwd), members: RULES_WIRE_MEMBERS }),
    );
    // A host runs a world's rules.js in the same sandbox as a table's, under the same limit.
    return [manifest, checkServerBundleSize(code)];
  } catch (error) {
    return [manifest, { name: 'Server Bundle', passed: false, message: 'rules.js could not be built', details: [(error as Error).message] }];
  }
}

async function validateRealtimeRules(cwd: string, config: ProjectConfig): Promise<ValidationResult[]> {
  const spinner = ora('Loading the real-time game...').start();
  let game: RealtimeGame<unknown, InputValue>;
  try {
    const { loadRealtimeGame } = await import('./game-runtime.js');
    game = await loadRealtimeGame(cwd, config, 'validate');
  } catch (error) {
    spinner.fail('Real-time game could not be loaded');
    return [{
      name: REALTIME_DECLARATION,
      passed: false,
      message: `Your real-time game could not be loaded, so it could not be checked: ${(error as Error).message}. Fix that error and run boardsmith validate again.`,
    }];
  }
  const agreement = agreementResult(realtimeCapabilityProblems(game));
  if (!agreement.passed) {
    spinner.fail('The realtimeGame cannot be played');
    return [agreement];
  }
  spinner.text = `Playing ${SMOKE_STEPS} steps twice from one seed...`;
  const problems = realtimeSmokeProblems(game);
  if (problems.length === 0) spinner.succeed('Real-time game plays the same states twice');
  else spinner.fail('Real-time game played different states from the same seed');
  return [agreement, {
    name: 'Real-time smoke check',
    passed: problems.length === 0,
    message: problems.length === 0 ? '' : 'Playing the same seed and steps twice did not give the same states',
    details: problems,
  }];
}

export async function validateProject(cwd: string, command: string, options: { typeCheck?: TypeCheckRun } = {}): Promise<void> {
  console.log(styleText('cyan', '\nValidating game...\n'));
  const { results, guidance } = await runValidation(cwd, command, options);
  printResults(results);
  if (hasBlockingFailure(results)) {
    throw new Error('Validation failed. Please fix the issues above.');
  }
  const warnings = results.filter((r) => !r.passed && r.severity === 'warning').length;
  for (const line of successGuidance(guidance, warnings)) console.log(line);
}

export async function validateCommand(): Promise<void> {
  await validateProject(process.cwd(), 'boardsmith validate');
}

function verdictLabel(result: ValidationResult): { icon: string; status: string } {
  if (result.passed) return { icon: styleText('green', '✓'), status: styleText('green', 'PASS') };
  if (result.severity === 'warning') {
    return { icon: styleText('yellow', '⚠'), status: styleText('yellow', 'WARN') };
  }
  return { icon: styleText('red', '✗'), status: styleText('red', 'FAIL') };
}

function printResults(results: ValidationResult[]): void {
  console.log(styleText('cyan', '\nValidation Results:\n'));

  for (const result of results) {
    const { icon, status } = verdictLabel(result);
    console.log(`  ${icon} ${result.name}: ${status}`);
    if (result.passed) continue;

    console.log(styleText('dim', `    ${result.message}`));
    for (const detail of result.details ?? []) {
      console.log(styleText('dim', `      - ${detail}`));
    }
  }

  console.log('');
}

export function successGuidance(backend: ValidationRun['guidance'], warnings: number): string[] {
  const lines = [
    warnings === 0
      ? styleText('green', 'All validation checks passed!\n')
      : styleText('yellow',
          `Validation passed with ${warnings} warning(s). They do not block publishing, but read them above: ` +
            'a warning is either something to fix or a check that could not run.\n',
        ),
    styleText('cyan', 'Next steps:'),
  ];
  if (backend === 'stepped') {
    lines.push(
      styleText('dim', '  boardsmith dev      - Play it, a seat per tab'),
      styleText('dim', "  boardsmith test     - Run its tests and the engine's checks"),
      styleText('dim', '  boardsmith publish  - Publish it, after `boardsmith verify`\n'),
    );
    return lines;
  }
  lines.push(
    styleText('dim', '  boardsmith dev      - Play it in two browsers on a local relay'),
    styleText('dim', '  boardsmith build    - Build for production'),
    styleText('dim', '  boardsmith publish  - Publish to shufflewick.pub\n'),
    styleText('yellow', 'Tip:') + styleText('dim', ' Run `boardsmith dev` and open the game in two browsers.'),
    styleText('dim', '     The host says where two pages first disagree and saves the steps to replay it.\n'),
  );
  return lines;
}

// Player count is not checked here: the rules are its only source.
export function checkMetadataIssues(config: Record<string, unknown>, stepped = false): string[] {
  const issues: string[] = [];

  // These seed the platform's game record on first publish; a boardsmith/stepped game's rules state its displayName, as `name`.
  const required = ['name', 'backend', ...(stepped ? [] : ['displayName']), 'description', 'audience', 'tags', 'playtime', 'cooperative'];
  for (const field of required) {
    if (config[field] === undefined || config[field] === null || config[field] === '') {
      issues.push(`Missing required field: ${field}`);
    }
  }

  issues.push(...checkTaxonomyShape(config));
  issues.push(...checkPlatformBlockShapes(config));
  issues.push(...checkPlatformIdsShape(config.platforms));
  issues.push(...agentsBlockProblems(config.agents));
  issues.push(...mutationBlockProblems(config.mutation));

  issues.push(...unknownKeyMessages(config));

  return issues;
}

export function checkTaxonomyShape(config: Record<string, unknown>): string[] {
  const issues: string[] = [];

  if (config.audience !== undefined && (typeof config.audience !== 'string' || config.audience.length === 0)) {
    issues.push('"audience" must be a non-empty string (e.g. "casual") — who the game is for.');
  }

  if (config.tags !== undefined) {
    const tags = config.tags;
    if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string' || t.length === 0)) {
      issues.push('"tags" must be an array of non-empty strings (e.g. ["abstract", "classic"]).');
    }
  }

  if (config.playtime !== undefined) {
    issues.push(...checkPlaytimeShape(config.playtime));
  }

  if (config.cooperative !== undefined && typeof config.cooperative !== 'boolean') {
    issues.push('"cooperative" must be a boolean — true when players win or lose together.');
  }

  return issues;
}

function checkBlockKeys(
  block: Record<string, unknown>,
  path: string,
  allowed: readonly string[],
): string[] {
  return findUnknownKeysIn(block, allowed).map(({ key, suggestion }) => (
    suggestion
      ? `Unknown key '${key}' in "${path}" — did you mean '${suggestion}'?`
      : `Unknown key '${key}' in "${path}" — not a recognized field of "${path}".`
  ));
}

function checkPlatformIdsShape(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) {
    return ['"platforms" must be an object of platform ids, e.g. { "prod": { "gameId": "...", "publisherId": "..." } }.'];
  }
  const issues = checkBlockKeys(raw, 'platforms', ALLOWED_PLATFORM_KEYS);
  for (const platform of ALLOWED_PLATFORM_KEYS) {
    const block = raw[platform];
    if (block === undefined) continue;
    const path = `platforms.${platform}`;
    if (!isRecord(block)) {
      issues.push(`"${path}" must be an object holding this game's "gameId" and "publisherId" on ${platform}.`);
      continue;
    }
    issues.push(...checkBlockKeys(block, path, ALLOWED_PLATFORM_ID_KEYS));
    for (const key of ALLOWED_PLATFORM_ID_KEYS) {
      if (block[key] !== undefined && typeof block[key] !== 'string') {
        issues.push(`"${path}.${key}" must be a string, as \`boardsmith publish --${platform}\` wrote it.`);
      }
    }
  }
  return issues;
}

// Shape only: the platform's own policy lives in games/src/manifest-schema.ts, and restating it here would drift.
function checkPlatformBlockShapes(config: Record<string, unknown>): string[] {
  const issues: string[] = [];

  if (config.backend !== undefined && !(GAME_BACKENDS as readonly unknown[]).includes(config.backend)) {
    issues.push(
      `"backend" must be ${GAME_BACKENDS.map((b) => `"${b}"`).join(', ')}: "table" is a game declared with \`rulesFor(schema).game\`, `
      + '"world" one declared with `worldRulesFor(schema).world`, and "realtime" runs '
      + 'in every player\'s browser in step with a relay, with no server rules. '
      + `Got ${JSON.stringify(config.backend)}.`,
    );
  }

  const firstTurnTip = firstTurnTipProblem(config.firstTurnTip, 'boardsmith.json');
  if (firstTurnTip !== undefined) issues.push(firstTurnTip);
  const palette = paletteBackendProblem(config);
  if (palette !== undefined) issues.push(palette);

  return issues;
}

function checkPlaytimeShape(playtime: unknown): string[] {
  const example = '"playtime" must be { "min": <minutes>, "max": <minutes> } (e.g. { "min": 15, "max": 30 })';

  if (typeof playtime !== 'object' || playtime === null || Array.isArray(playtime)) {
    return [`${example}.`];
  }

  const { min, max } = playtime as { min?: unknown; max?: unknown };
  if (!Number.isInteger(min) || !Number.isInteger(max)) {
    return [`${example} — min and max must be integers (minutes).`];
  }
  if ((min as number) < 1) {
    return ['"playtime.min" must be at least 1 minute.'];
  }
  if ((min as number) > (max as number)) {
    return [`"playtime.min" (${min}) must be <= "playtime.max" (${max}).`];
  }
  return [];
}

function validateMetadata(config: ProjectConfig, stepped: boolean): ValidationResult {
  const issues = checkMetadataIssues(config, stepped);
  return {
    name: 'Metadata',
    passed: issues.length === 0,
    message: issues.length > 0 ? 'Missing or invalid metadata' : '',
    details: issues,
  };
}

// vue-tsc, not tsc: tsc cannot read .vue files, and vue-tsc resolves each file's own vue so a game can upgrade vue freely.
export async function typeCheckProject(projectDir: string): Promise<TypeCheckRun> {
  const cwd = realpathSync(projectDir);
  let run: { code: number; stdout: string };
  try {
    run = await runVueTsc(cwd, ['--listFiles']);
  } catch (error) {
    return {
      result: { name: 'TypeScript', passed: false, message: `Could not type-check: ${(error as Error).message}` },
      programFiles: [],
      compilerReport: [],
    };
  }
  const programFiles = parseProgramFiles(run.stdout);
  const listed = new Set(programFiles);
  const compilerReport = run.stdout.split('\n').filter((line) => line.trim() !== '' && !listed.has(line.trim()));
  if (run.code === 0) return { result: { name: 'TypeScript', passed: true, message: '' }, programFiles, compilerReport };
  const allErrors = run.stdout.split('\n').filter((line) => line.includes('error TS'));
  return {
    result: {
      name: 'TypeScript',
      passed: false,
      message: 'TypeScript compilation failed',
      details: typeScriptFailureDetails(cwd, allErrors),
    },
    programFiles,
    compilerReport,
  };
}

export function typeScriptFailureDetails(cwd: string, allErrors: string[]): string[] {
  const maxShown = 20;
  const shown = allErrors.slice(0, maxShown);
  const remaining = allErrors.length - shown.length;
  if (remaining > 0) {
    shown.push(`... and ${remaining} more error${remaining === 1 ? '' : 's'}. Run \`boardsmith typecheck\` for full output.`);
  }

  const builtRevision = lastBuiltEngineRevision(cwd);
  const engineChange =
    builtRevision === undefined
      ? null
      : engineChangeHint({
          diagnostics: allErrors,
          sourceLine: gameSourceLine(cwd),
          builtRevision,
          history: ENGINE_CONTRACT.history,
        });
  const details = [
    ...(engineChange ?? []),
    ...shown,
  ];
  return details.length > 0 ? details : ['Run `boardsmith typecheck` for details'];
}

function lastBuiltEngineRevision(cwd: string): number | undefined {
  const manifestPath = join(cwd, 'dist', 'manifest.json');
  if (!existsSync(manifestPath)) return undefined;
  let manifest: { engineRevision?: unknown };
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { engineRevision?: unknown };
  } catch {
    throw new Error('dist/manifest.json is not valid JSON. Run `boardsmith build` to write it again, then run `boardsmith validate`.');
  }
  return typeof manifest.engineRevision === 'number' ? manifest.engineRevision : undefined;
}

function gameSourceLine(cwd: string): (file: string, line: number) => string | undefined {
  const files = new Map<string, string[] | undefined>();
  return (file, line) => {
    if (!files.has(file)) {
      const path = resolvePath(cwd, file);
      files.set(file, existsSync(path) ? readFileSync(path, 'utf-8').split('\n') : undefined);
    }
    return files.get(file)?.[line - 1];
  };
}

export function parseProgramFiles(output: string): string[] {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => ABSOLUTE_PATH_RE.test(line) && !DIAGNOSTIC_RE.test(line));
}

// tsc lists Windows files as C:/..., with forward slashes; accept either separator after the drive letter.
const ABSOLUTE_PATH_RE = /^(\/|[A-Za-z]:[\\/])/;

const DIAGNOSTIC_RE = /\(\d+,\d+\): (error|warning) TS\d+:/;

export function findUntypedTestFiles(
  programFiles: string[],
  testFiles: string[],
  cwd: string,
): string[] {
  const compiled = new Set(programFiles.map((file) => resolvePath(cwd, file)));
  return testFiles
    .map((file) => resolvePath(cwd, file))
    .filter((file) => !compiled.has(file))
    .map((file) => posixRelative(cwd, file));
}

async function validateTestTypeCoverage(
  cwd: string,
  programFiles: string[],
): Promise<ValidationResult> {
  const name = 'Test Type Coverage';

  if (!existsSync(join(cwd, 'tests'))) {
    return { name, passed: true, message: '' };
  }

  const listing = await listVitestFiles(cwd);
  if (!listing.ok) {
    return {
      name,
      passed: false,
      message: 'Could not ask vitest which test files it runs',
      details: [
        listing.refusal ?? 'Run `node_modules/.bin/vitest list --filesOnly` to see why.',
        'A tests/ directory that vitest cannot enumerate means `boardsmith test` runs nothing this check could cover.',
      ],
    };
  }

  const untyped = findUntypedTestFiles(programFiles, listing.files, cwd);
  if (untyped.length === 0) {
    return { name, passed: true, message: '' };
  }

  const shown = untyped.slice(0, 20);
  const remaining = untyped.length - shown.length;
  if (remaining > 0) {
    shown.push(`... and ${remaining} more file${remaining === 1 ? '' : 's'}.`);
  }

  return {
    name,
    passed: false,
    message: `${untyped.length} file${untyped.length === 1 ? '' : 's'} vitest runs ${untyped.length === 1 ? 'is' : 'are'} never type-checked`,
    details: [
      ...shown,
      'Add them to `include` in tsconfig.json (usually `"include": ["src/**/*", "tests/**/*"]`).',
      'If tsconfig sets `rootDir: "./src"`, remove it: an include reaching outside it is a TS6059 config error.',
    ],
  };
}

// Read from the JSON file vitest writes, not stdout, where anything a config or plugin prints would pass for a file.
export async function listVitestFiles(cwd: string): Promise<{ ok: boolean; files: string[]; refusal?: string }> {
  const scratch = mkdtempSync(join(tmpdir(), 'boardsmith-vitest-list-'));
  try {
    const files = new Set<string>();
    for (const [i, mode] of [[], ['--mode', SIM_MODE, '--passWithNoTests']].entries()) {
      const listPath = join(scratch, `files-${i}.json`);
      let code: number;
      try {
        ({ code } = await runToolCapturingStdout('vitest', ['list', '--filesOnly', ...mode, `--json=${listPath}`], { cwd }));
      } catch (error) {
        return { ok: false, files: [], refusal: (error as Error).message };
      }
      if (code !== 0 || !existsSync(listPath)) return { ok: false, files: [] };
      for (const entry of JSON.parse(readFileSync(listPath, 'utf-8')) as Array<{ file: string }>) files.add(entry.file);
    }
    return { ok: true, files: [...files] };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function validateSecurity(cwd: string, realtime: boolean): Promise<ValidationResult> {
  const srcDir = join(cwd, 'src');
  if (!existsSync(srcDir)) {
    return {
      name: 'Security',
      passed: false,
      message: 'src directory not found',
    };
  }

  // Scans all of src/, UI included, because nondeterminism anywhere reachable from game state breaks replays, undo, bots and sync.
  const violations = scanSandboxViolations(cwd, realtime);
  const details = violations.map((v) => `${v.file}:${v.line}:${v.column} - ${v.message}`);

  return {
    name: 'Security',
    passed: violations.length === 0,
    message: violations.length > 0
      ? 'Forbidden APIs detected (non-deterministic / network / filesystem / timers / eval)'
      : '',
    details: details.slice(0, 10),
  };
}

const NOT_MEASURED = 'Bundle size not measured; publish builds and checks it before upload';

export async function validateBundleSize(cwd: string, backend: ValidatedBackend): Promise<ValidationResult> {
  const distDir = join(cwd, 'dist');
  const rulesJsPath = join(distDir, 'rules', 'rules.js');

  // Unmeasured is a warning, not a pass: publish builds and measures again (#845).
  if (!existsSync(distDir) || !existsSync(backend === 'realtime' ? join(distDir, 'ui', UI_ENTRY) : rulesJsPath)) {
    return {
      name: 'Bundle Size',
      passed: false,
      severity: 'warning',
      message: NOT_MEASURED,
      details: ['No build found in dist/. Run `boardsmith build` to measure it now.'],
    };
  }

  // A linked folder fails publish however often it rebuilds, so it blocks here rather than warns (#1114).
  try {
    listFiles(distDir, { sourceTree: false });
  } catch (error) {
    return { name: 'Bundle Size', passed: false, message: (error as Error).message };
  }

  const issues: string[] = [];
  const notes: string[] = [];
  let measured = true;

  if (backend === 'realtime') {
    notes.push('A real-time game has no server rules: its simulation is in its page, measured with the rest of the bundle below.');
  }

  // The server limits the uploaded zip, so measure the zip publish would upload; the zip-bomb ceilings apply to the inflated files.
  try {
    const files = readDistDir(distDir);
    issues.push(...describeUncompressedViolations(files));
    const zip = createZip(files);
    const zipViolation = describeZipSizeViolation(zip.length);
    if (zipViolation) issues.push(zipViolation);
    notes.push(`Compressed bundle (publish zip): ${formatBytes(zip.length)} / ${formatBytes(MAX_UPLOAD_ZIP_BYTES)}`);
  } catch (error) {
    const reason = (error as Error).message.split('\n')[0];
    notes.push(`Compressed bundle: not measurable (${reason}). Run \`boardsmith build\` to measure it now.`);
    measured = false;
  }

  if (issues.length > 0) {
    return { name: 'Bundle Size', passed: false, message: 'Bundle size limits exceeded', details: issues };
  }
  if (!measured) {
    return { name: 'Bundle Size', passed: false, severity: 'warning', message: NOT_MEASURED, details: notes };
  }
  return { name: 'Bundle Size', passed: true, message: '', details: notes };
}

// The size the platform measures, of the rules.js the game publishes.
export function checkServerBundleSize(code: string): ValidationResult {
  const name = 'Server Bundle Size';
  const rawBytes = Buffer.byteLength(code, 'utf-8');
  const encoded = encodedRulesBytes(code);
  const violation = describeTableRulesViolation(rawBytes, encoded);
  if (violation) return { name, passed: false, message: 'rules.js is over the executor limit', details: [violation] };
  const warning = describeTableRulesWarning(rawBytes, encoded);
  return {
    name,
    passed: true,
    message: '',
    details: [
      ...(warning ? [`Warning: ${warning}`] : []),
      `rules.js: ${formatBytes(encoded)} encoded / ${formatBytes(MAX_TABLE_RULES_ENCODED_BYTES)} executor limit (${formatBytes(rawBytes)} on disk)`,
    ],
  };
}

function findAbsolutePathIssues(cwd: string, files: string[], publicDirs: string[]): string[] {
  const issues: string[] = [];
  for (const filePath of files) {
    const content = readFileSync(filePath, 'utf-8');
    const offending = publicDirs.find((dir) => ['"', "'", '`'].some((quote) => content.includes(`${quote}/${dir}/`)));
    if (offending) {
      issues.push(`${posixRelative(cwd, filePath)}: absolute path "/${offending}/..." found`);
    }
  }
  return issues;
}

// deriveManifest copies these keys verbatim into the manifest, and no other scan opens boardsmith.json, so a dangling path ships otherwise.
function findDanglingManifestAssets(cwd: string, config: ProjectConfig): string[] {
  const issues: string[] = [];
  for (const key of ASSET_PATH_KEYS) {
    const declared = config[key];
    if (typeof declared !== 'string' || declared.length === 0) continue;
    if (existsSync(resolvePath(cwd, declared))) continue;
    issues.push(
      `boardsmith.json "${key}": "${declared}" names a file that does not exist. ` +
        `Add the file at ${resolvePath(cwd, declared)}, or remove the "${key}" key.`,
    );
  }
  return issues;
}

// Prefix matching as CSP does it: an image URL no imageSources entry covers renders locally and is blocked once published.
function findUndeclaredImageSources(cwd: string, files: string[], config: ProjectConfig): string[] {
  const declared = declaredImageSources(config);
  const found = new Map<string, string>();
  for (const filePath of files) {
    const content = readFileSync(filePath, 'utf-8');
    for (const match of content.matchAll(REMOTE_IMAGE_URL_RE)) {
      const url = match[0];
      if (declared.some((source) => coversUrl(source, url))) continue;
      if (!found.has(url)) found.set(url, filePath.replace(cwd + '/', ''));
    }
  }

  return [...found].map(([url, where]) => {
    const origin = originOf(url);
    return (
      `${where}: "${url}" is loaded from outside the bundle, and boardsmith.json declares no ` +
      `imageSources entry covering it. A published bundle may only load images from its own ` +
      `files and from the origins it declares, so this picture renders here and is blocked ` +
      `once the game is published. Add "${origin}" (or a narrower path prefix ending in "/") ` +
      `to "imageSources" in boardsmith.json.`
    );
  });
}

function declaredImageSources(config: ProjectConfig): string[] {
  return Array.isArray(config.imageSources)
    ? config.imageSources.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function coversUrl(source: string, url: string): boolean {
  return source.endsWith('/') ? url.startsWith(source) : url.startsWith(`${source}/`);
}

function originOf(url: string): string {
  const afterScheme = url.indexOf('://') + 3;
  const slash = url.indexOf('/', afterScheme);
  return slash === -1 ? url : url.slice(0, slash);
}

const REMOTE_IMAGE_URL_RE =
  /https?:\/\/[A-Za-z0-9._~:\/?#[\]@!$&'()*+,;=%-]+?\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)/gi;

export async function validateAssetPaths(cwd: string, config: ProjectConfig): Promise<ValidationResult> {
  const danglingIssues = findDanglingManifestAssets(cwd, config);

  const publicDir = join(cwd, 'public');
  const publicDirs = existsSync(publicDir)
    ? readdirSync(publicDir, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => e.name)
    : [];

  // Rules code names assets too ($images is set in src/rules/game.ts), so the rules bundle is scanned as well (ShufflewickPub #260).
  let filesToScan: string[];
  let remoteFiles: string[];
  try {
    filesToScan = publicDirs.length > 0
      ? [
          ...listFiles(join(cwd, 'dist', 'ui', 'assets'), { sourceTree: false, suffixes: ['.js'] }),
          ...listFiles(join(cwd, 'dist', 'rules'), { sourceTree: false, suffixes: ['.js'] }),
          ...listFiles(join(cwd, 'data'), { sourceTree: false, suffixes: ['.json'] }),
        ]
      : [];
    remoteFiles = [
      ...listFiles(join(cwd, 'dist', 'ui'), { sourceTree: false, suffixes: ['.js', '.css', '.html'] }),
      ...listFiles(join(cwd, 'dist', 'rules'), { sourceTree: false, suffixes: ['.js'] }),
      ...listFiles(join(cwd, 'data'), { sourceTree: false, suffixes: ['.json'] }),
    ];
  } catch (error) {
    // A linked folder is a failed check, not a crash, so every other check still prints (#1114).
    return { name: 'Asset Paths', passed: false, message: (error as Error).message, details: danglingIssues };
  }

  const absoluteIssues = findAbsolutePathIssues(cwd, filesToScan, publicDirs);
  const remoteIssues = findUndeclaredImageSources(cwd, remoteFiles, config);

  if (danglingIssues.length === 0 && absoluteIssues.length === 0 && remoteIssues.length === 0) {
    return { name: 'Asset Paths', passed: true, message: '' };
  }

  const details: string[] = [...danglingIssues];
  if (remoteIssues.length > 0) {
    if (details.length > 0) details.push('');
    details.push(...remoteIssues.slice(0, 5));
  }
  if (absoluteIssues.length > 0) {
    if (details.length > 0) details.push('');
    details.push(
      ...absoluteIssues.slice(0, 5),
      '',
      'Use relative paths (e.g., "sectors/image.jpg" not "/sectors/image.jpg")',
      'Absolute paths starting with "/" resolve to the domain root,',
      'which doesn\'t match the game\'s asset path on the platform.',
    );
  }

  return {
    name: 'Asset Paths',
    passed: false,
    message: assetPathMessage(danglingIssues, absoluteIssues, remoteIssues),
    details,
  };
}

export async function validateCoverArt(cwd: string, config: ProjectConfig): Promise<ValidationResult> {
  const problems = coverArtProblems(cwd, config);
  if (problems.length === 0) return { name: 'Cover Art', passed: true, message: '' };
  return { name: 'Cover Art', passed: false, message: 'Cover art is outside the platform\'s spec', details: problems };
}

function assetPathMessage(
  dangling: readonly string[],
  absolute: readonly string[],
  remote: readonly string[],
): string {
  const parts: string[] = [];
  if (dangling.length > 0) parts.push('boardsmith.json declares an asset the project does not have');
  if (absolute.length > 0) parts.push('absolute asset paths will break on the publishing platform');
  if (remote.length > 0) parts.push('remote images are used but not declared in imageSources');
  const sentence = parts.join(', and ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export async function validateRequiredFiles(
  cwd: string,
  backend: ValidatedBackend,
  config: { paths?: { rules?: string; ui?: string } },
): Promise<ValidationResult> {
  const rulesDir = resolveRulesDir(cwd, config);
  const required = [
    'boardsmith.json',
    'package.json',
    posixRelative(cwd, join(rulesDir, 'index.ts')),
    ...(backend === 'realtime' ? [posixRelative(cwd, realtimePagePath(cwd, config))] : []),
  ];

  const missing: string[] = [];

  for (const file of required) {
    if (!existsSync(join(cwd, file))) {
      missing.push(file);
    }
  }

  return {
    name: 'Required Files',
    passed: missing.length === 0,
    message: missing.length > 0 ? 'Missing required files' : '',
    details: missing,
  };
}

const REALTIME_DECLARATION = 'Real-time game declaration';

function agreementResult(problems: string[]): ValidationResult {
  if (problems.length === 0) return { name: REALTIME_DECLARATION, passed: true, message: '' };
  return {
    name: REALTIME_DECLARATION,
    passed: false,
    message: `${problems.length} problem(s) with the rules' realtimeGame. boardsmith build refuses these too.`,
    details: problems,
  };
}
