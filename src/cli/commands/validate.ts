import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { styleText } from 'node:util';
import ora from 'ora';
import { scanSandboxViolations } from '../lib/sandbox-scan.js';
import { listFiles } from '../lib/source-files.js';
import {
  findUnknownKeysIn,
  unknownKeyMessages,
  ALLOWED_ROUND_DEADLINE_KEYS,
  ALLOWED_NAMED_ACTION_KEYS,
  ALLOWED_PLATFORM_KEYS,
  ALLOWED_PLATFORM_ID_KEYS,
  ASSET_PATH_KEYS,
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
import { realtimePagePath, requireGameProject, resolveRulesDir, tableUiState, TABLE_UI_ENTRY } from '../lib/game-project.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { runToolCapturingStdout } from '../lib/run-tool.js';
import { runVueTsc } from '../lib/vue-tsc.js';
import { resolveRealtimeMode, resolveWorldMode, WORLD_AUTHORING_DOC } from '../lib/world-project.js';
import { GAME_BACKENDS, capabilityContradictions, firstTurnTipProblem, isGameBackend, maxWatchSecondsProblem, shipsBot, timePerTurnProblem } from '../../session/index.js';
import { type TableBuild, constructBuild, describeBuild, tableBuilds } from '../../session/capabilities.js';
import type { GameDefinition } from '../../session/index.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';
import { realtimeSmokeProblems, SMOKE_STEPS } from '../lib/realtime-smoke.js';
import { parseImageInfo } from '../../ui/utils/image.js';
import {
  auditChoiceCardinality,
  auditWorldChoiceCardinality,
  describeCrowdedLevel,
  describeUnboundedChoiceStep,
  MAX_FLAT_CHOICE_CANDIDATES,
  MAX_LEVEL_BUTTONS,
  type ChoiceAudit,
  type ChoiceCardinalityBackend,
  type CrowdedLevel,
  type UnboundedChoiceStep,
} from '../lib/choice-cardinality.js';
import type { Game, GameElement, GameOptions } from '../../engine/index.js';
import { ENGINE_CONTRACT, RULES_WIRE_MEMBERS } from '../../contract/index.js';
import type { GameRules } from '../../next/index.js';
import { engineChangeHint } from '../lib/engine-changes.js';
import { isRecord } from '../../utils/is-record.js';
import { getProjectContext } from '../lib/project-context.js';
import { posixRelative, toPosix } from '../lib/posix-path.js';
import { unstartedFixtures } from './test-step-check.js';
import { FIXTURE_FORMS } from './test-step-ast.js';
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

type ValidatedBackend = 'table' | 'world' | 'realtime';

interface ValidationRun {
  results: ValidationResult[];
  // What to tell the author next: a boardsmith/next game, table or world, is played and checked the same way.
  guidance: ValidatedBackend | 'next';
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
  const worldMode = resolveWorldMode(config);
  const realtime = resolveRealtimeMode(config);
  const backend = worldMode ? 'world' : realtime ? 'realtime' : 'table';
  const loaded = backend === 'realtime' ? { game: undefined } : await nextGameIn(cwd, config);

  // displayName is the one field the engines disagree on, so it waits for rules that load to say which engine they use.
  results.push(validateMetadata(config, !('game' in loaded && loaded.game === undefined)));

  const typeCheck = options.typeCheck ?? (await typeCheckProject(cwd));
  results.push(typeCheck.result);

  results.push(await validateTestTypeCoverage(cwd, typeCheck.programFiles));

  results.push(await validateSecurity(cwd, realtime));

  results.push(await validateAssetPaths(cwd, config));

  results.push(await validateCoverArt(cwd, config));

  results.push(await validateBundleSize(cwd, backend));

  results.push(...await rulesChecks(cwd, config, backend, loaded));

  return { results, guidance: 'game' in loaded && loaded.game !== undefined ? 'next' : backend };
}

type LoadedRules = { readonly game: GameRules<unknown> | undefined } | { readonly failed: ValidationResult };

async function rulesChecks(cwd: string, config: ProjectConfig, backend: ValidatedBackend, loaded: LoadedRules): Promise<ValidationResult[]> {
  if ('failed' in loaded) return [loaded.failed];
  const next = loaded.game;
  const requiredFiles = await validateRequiredFiles(cwd, next === undefined ? backend : 'next', config);
  if (backend === 'realtime') return [requiredFiles, ...await validateRealtimeRules(cwd, config)];
  if (next !== undefined) return [requiredFiles, ...await validateNextRules(cwd, config, next)];
  return [requiredFiles, ...await elementRulesChecks(projectRules(cwd, config), backend === 'world')];
}

async function elementRulesChecks(rules: ReturnType<typeof projectRules>, worldMode: boolean): Promise<ValidationResult[]> {
  const results = [
    ...await validateServerBundle(rules, worldMode ? 'world' : 'table'),
    ...await validateChoiceCardinality(rules, worldMode),
    await validateRulesAgreement(rules),
  ];
  if (worldMode) return [...results, await validateWorldFixtures(rules)];
  return [...results, await validateSpriteImages(rules), await validateBot(rules)];
}

// Which engine the rules are written for is known only once they load, so rules that do not load are the one failure reported.
async function nextGameIn(cwd: string, config: ProjectConfig): Promise<LoadedRules> {
  const { configuredNextGame } = await import('../lib/next-game.js');
  try {
    return { game: await configuredNextGame(cwd, config, 'validate') };
  } catch (error) {
    return { failed: { name: 'Rules', passed: false, message: 'The rules did not load, so they could not be checked', details: [(error as Error).message] } };
  }
}

// A boardsmith/next game's manifest comes from its rules, and its rules.js must fit the host; its other checks run in `boardsmith test`.
async function validateNextRules(cwd: string, config: ProjectConfig, game: GameRules<unknown>): Promise<ValidationResult[]> {
  const { deriveNextManifest } = await import('./build.js');
  const { buildNextBundle } = await import('./game-runtime.js');
  let manifest: ValidationResult = { name: 'Manifest', passed: true, message: '' };
  try {
    deriveNextManifest(config, game);
  } catch (error) {
    manifest = { name: 'Manifest', passed: false, message: 'The manifest cannot be derived from the rules', details: [(error as Error).message] };
  }
  try {
    const code = await withCommandBuildDir(cwd, 'validate', (tempDir) =>
      buildNextBundle({ rulesPath: resolveRulesDir(cwd, config), tempDir, context: getProjectContext(cwd), members: RULES_WIRE_MEMBERS }),
    );
    // A host runs a world's rules.js in the same sandbox as a table's, under the same limit; only an old-engine world loads its own.
    return [manifest, checkServerBundleSize(code, 'table')];
  } catch (error) {
    return [manifest, { name: 'Server Bundle', passed: false, message: 'rules.js could not be built', details: [(error as Error).message] }];
  }
}

// Choice cardinality, sprites, bots and world fixtures check a table or world's rules; a real-time game has none of them.
async function validateRealtimeRules(cwd: string, config: ProjectConfig): Promise<ValidationResult[]> {
  const spinner = ora('Loading the real-time game...').start();
  let game: RealtimeGame<unknown, InputValue>;
  try {
    const { loadRealtimeGame } = await import('./game-runtime.js');
    game = await loadRealtimeGame(cwd, config, 'validate');
  } catch (error) {
    spinner.fail('Real-time game could not be loaded');
    return [{
      name: RULES_AGREEMENT,
      passed: false,
      message: `Your real-time game could not be loaded, so it could not be checked: ${(error as Error).message}. Fix that error and run boardsmith validate again.`,
    }];
  }
  const agreement = agreementResult(capabilityContradictions({ backend: 'realtime', definition: game, declared: config }));
  if (!agreement.passed) {
    spinner.fail('Rules and boardsmith.json disagree');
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
  if (backend === 'next') {
    lines.push(
      styleText('dim', '  boardsmith dev      - Play it, a seat per tab'),
      styleText('dim', "  boardsmith test     - Run its tests and the engine's checks"),
      styleText('dim', '  boardsmith publish  - Publish it, after `boardsmith verify`\n'),
    );
    return lines;
  }
  if (backend === 'realtime') {
    lines.push(
      styleText('dim', '  boardsmith dev      - Play it in two browsers on a local relay'),
      styleText('dim', '  boardsmith build    - Build for production'),
      styleText('dim', '  boardsmith publish  - Publish to boardsmith.io\n'),
      styleText('yellow', 'Tip:') + styleText('dim', ' Run `boardsmith dev` and open the game in two browsers.'),
      styleText('dim', '     The host says where two pages first disagree and saves the steps to replay it.\n'),
    );
    return lines;
  }
  if (backend === 'world') {
    lines.push(
      styleText('dim', '  boardsmith dev      - Run this world: genesis, its durable store, and its seats'),
      styleText('dim', '  boardsmith build    - Build for production'),
      styleText('dim', '  boardsmith publish  - Publish to boardsmith.io\n'),
      styleText('yellow', 'World:') +
        styleText('dim',
          ' this game declares a persistent world, and `boardsmith dev` runs it: the\n' +
            '       project\'s durable local store, genesis once, a seat per browser, and scheduled\n' +
            '       events firing on their due time. `boardsmith dev --reset` deletes the world and\n' +
            `       runs genesis again. BoardSmith ${WORLD_AUTHORING_DOC} is the authoring guide.\n`,
        ),
      styleText('yellow', 'Tip:') + styleText('dim', ' Run `boardsmith dev`, take a seat, and issue your world\'s commands.'),
      styleText('dim', '     The host says every refusal out loud, including:'),
      styleText('dim', '     - A handler reading a partition its partitions() did not declare'),
      styleText('dim', '     - A schedule past this world\'s caps, or at an invalid delay\n'),
    );
    return lines;
  }
  lines.push(
    styleText('dim', '  boardsmith dev      - Test gameplay and check for runtime warnings'),
    styleText('dim', '  boardsmith build    - Build for production'),
    styleText('dim', '  boardsmith publish  - Publish to boardsmith.io\n'),
    styleText('yellow', 'Tip:') + styleText('dim', ' Run `boardsmith dev` and play through your game.'),
    styleText('dim', '     The engine will warn about issues like:'),
    styleText('dim', '     - Flow steps referencing non-existent actions'),
    styleText('dim', '     - Element reference comparisons instead of ID comparisons\n'),
  );
  return lines;
}

// Player count is not checked here: the compiled gameDefinition is its only source, and a leftover playerCount key is flagged as removed.
export function checkMetadataIssues(config: Record<string, unknown>, next = false): string[] {
  const issues: string[] = [];

  // These seed the platform's game record on first publish; a boardsmith/next game's rules state its displayName, as `name`.
  const required = ['name', 'backend', ...(next ? [] : ['displayName']), 'description', 'audience', 'tags', 'playtime', 'cooperative'];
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

  if (config.colorPalette !== undefined) {
    issues.push(...checkColorPaletteShape(config.colorPalette));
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

  if (config.backend !== undefined && !isGameBackend(config.backend)) {
    issues.push(
      `"backend" must be ${GAME_BACKENDS.map((b) => `"${b}"`).join(', ')} — "table" holds the `
      + 'whole element tree resident, snapshots per action, and keeps history, undo, bots and '
      + 'spectators; "world" keeps only named partitions resident and runs continuously; "realtime" runs '
      + 'in every player\'s browser in step with a relay, with no server rules. '
      + `Got ${JSON.stringify(config.backend)}.`,
    );
  }

  const timePerTurn = timePerTurnProblem(config.defaultTimePerTurn);
  if (timePerTurn !== undefined) issues.push(timePerTurn);
  const maxWatch = maxWatchSecondsProblem(config.maxWatchSeconds);
  if (maxWatch !== undefined) issues.push(maxWatch);
  const firstTurnTip = firstTurnTipProblem(config.firstTurnTip);
  if (firstTurnTip !== undefined) issues.push(firstTurnTip);

  if (config.idleAction !== undefined) {
    issues.push(...checkNamedActionShape(
      config.idleAction,
      'idleAction',
      'the legal no-op action the platform submits for a seat whose deadline expired',
    ));
  }
  if (config.roundDeadline !== undefined) {
    issues.push(...checkRoundDeadlineShape(config.roundDeadline));
  }

  return issues;
}

function checkNamedActionShape(raw: unknown, path: string, names: string): string[] {
  if (!isRecord(raw)) {
    return [`"${path}" must be an object naming ${names}, e.g. { "name": "pass" }.`];
  }

  const issues = checkBlockKeys(raw, path, ALLOWED_NAMED_ACTION_KEYS);

  if (typeof raw.name !== 'string' || raw.name.length === 0) {
    issues.push(`"${path}.name" must be a non-empty string naming ${names}, exactly as your rules register the action.`);
  }
  if (raw.args !== undefined && !isRecord(raw.args)) {
    issues.push(`"${path}.args" must be an object of literal action arguments if present (e.g. { "count": 1 }).`);
  }

  return issues;
}

function checkRoundDeadlineShape(raw: unknown): string[] {
  const example = '"roundDeadline" must be { "defaultHours", "minHours", "maxHours" } integer hours (e.g. { "defaultHours": 24, "minHours": 6, "maxHours": 72 })';
  if (!isRecord(raw)) return [`${example}.`];

  const issues = checkBlockKeys(raw, 'roundDeadline', ALLOWED_ROUND_DEADLINE_KEYS);

  const bad = (['defaultHours', 'minHours', 'maxHours'] as const).filter(
    (key) => !Number.isInteger(raw[key]),
  );
  if (bad.length > 0) {
    issues.push(`${example} — ${bad.map((b) => `"${b}"`).join(', ')} missing or not an integer.`);
  }
  if (raw.mindingSafe !== undefined && typeof raw.mindingSafe !== 'boolean') {
    issues.push('"roundDeadline.mindingSafe" must be a boolean if present — your acknowledgement that a caretaker bot may play an absent player\'s seat in this game.');
  }
  if (bad.length > 0) return issues;

  const { defaultHours, minHours, maxHours } = raw as { defaultHours: number; minHours: number; maxHours: number };
  if (minHours > maxHours) {
    issues.push(`"roundDeadline.minHours" (${minHours}) must be <= "roundDeadline.maxHours" (${maxHours}).`);
  } else if (defaultHours < minHours || defaultHours > maxHours) {
    issues.push(`"roundDeadline.defaultHours" (${defaultHours}) must be between "roundDeadline.minHours" (${minHours}) and "roundDeadline.maxHours" (${maxHours}).`);
  }

  return issues;
}

// Lobby sessions store the chosen colorId, so a palette color without a stable id breaks color selection.
function checkColorPaletteShape(palette: unknown): string[] {
  const example = 'each "colorPalette" entry must be { "id", "hex", "label" } non-empty strings (e.g. { "id": "red", "hex": "#e74c3c", "label": "Red" })';
  if (!Array.isArray(palette)) return [`"colorPalette" must be an array; ${example}.`];
  const issues: string[] = [];
  palette.forEach((entry, i) => {
    const bad = ['id', 'hex', 'label'].filter(
      (key) => typeof (entry as Record<string, unknown>)?.[key] !== 'string' || !(entry as Record<string, unknown>)[key],
    );
    if (bad.length > 0) {
      issues.push(`colorPalette[${i}] is missing/invalid ${bad.map((b) => `"${b}"`).join(', ')} — ${example}.`);
    }
  });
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

function validateMetadata(config: ProjectConfig, next: boolean): ValidationResult {
  const issues = checkMetadataIssues(config, next);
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
  if (!existsSync(distDir) || !existsSync(backend === 'realtime' ? join(distDir, 'ui', TABLE_UI_ENTRY) : rulesJsPath)) {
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

// The size the platform measures, of the bundle the game publishes; a world's rules never travel in a request (#220).
export function checkServerBundleSize(code: string, backend: 'table' | 'world'): ValidationResult {
  const name = 'Server Bundle Size';
  const rawBytes = Buffer.byteLength(code, 'utf-8');
  if (backend === 'world') {
    return { name, passed: true, message: '', details: [`rules.js: ${formatBytes(rawBytes)} (a world loads rules from the bundle store, so the table executor's request limit does not apply)`] };
  }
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

// The entry points the platform calls in each backend's bundle (#1948).
const SERVER_ENTRY_POINTS: Record<'table' | 'world', readonly string[]> = {
  table: ['gameDefinition', 'execute'],
  world: ['gameDefinition', 'worldChild'],
};

function checkServerBundleEntries(load: () => Record<string, unknown>, backend: 'table' | 'world'): ValidationResult {
  const name = 'Server Bundle';
  let exported: Record<string, unknown>;
  try {
    exported = load();
  } catch (error) {
    return { name, passed: false, message: 'rules.js does not load the way the platform loads it', details: [(error as Error).message] };
  }
  const missing = SERVER_ENTRY_POINTS[backend].filter((entry) => exported[entry] === undefined);
  if (missing.length > 0) {
    return {
      name,
      passed: false,
      message: `rules.js exports no ${missing.join(' or ')}`,
      details: ['The platform calls these to run the game. Export a gameDefinition from your rules index, then rebuild with `boardsmith build`.'],
    };
  }
  return { name, passed: true, message: '', details: ['rules.js carries the engine and loads with nothing to require'] };
}

// Built exactly as `boardsmith build` builds it, so what passes here is the bundle publish uploads (#1948).
export async function validateServerBundle(rules: ProjectRules, backend: 'table' | 'world'): Promise<ValidationResult[]> {
  const { cwd, config } = rules;
  const { buildServerBundle, evaluateServerBundle } = await import('./game-runtime.js');
  let code: string;
  try {
    code = await withCommandBuildDir(cwd, 'validate', (tempDir) =>
      buildServerBundle({ rulesPath: resolveRulesDir(cwd, config), tempDir, context: getProjectContext(cwd), backend, gameOptions: config.gameOptions }),
    );
  } catch (error) {
    return [{ name: 'Server Bundle', passed: false, message: 'rules.js could not be built', details: [(error as Error).message] }];
  }
  const entries = checkServerBundleEntries(() => evaluateServerBundle(code), backend);
  const results = [checkServerBundleSize(code, backend), entries];
  // A table bundle is marked to run once for many tables (#2016); a world runs one world per copy.
  if (entries.passed && backend === 'table') results.push(await validateSharedCopy(code));
  return results;
}

async function validateSharedCopy(code: string): Promise<ValidationResult> {
  const { checkSharedCopy } = await import('./shared-copy-check.js');
  const name = 'One Copy, Many Tables';
  const verdict = await checkSharedCopy(code);
  return verdict.passed
    ? { name, passed: true, message: '', details: [verdict.summary] }
    : { name, passed: false, message: verdict.problem, details: verdict.details };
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

function uiFilesRequired(cwd: string, backend: ValidatedBackend, config: { paths?: { ui?: string } }): string[] {
  if (backend === 'realtime') return [posixRelative(cwd, realtimePagePath(cwd, config))];
  if (backend === 'world') return ['src/ui/uis.ts', 'world.html', 'src/world-main.ts'];
  return tableUiState(cwd).state === 'none' ? [] : [TABLE_UI_ENTRY, 'src/ui/uis.ts', 'src/ui/App.vue'];
}

const RULES_FILES: Readonly<Record<ValidatedBackend | 'next', readonly string[]>> = {
  table: ['index.ts', 'game.ts'],
  next: ['index.ts'],
  world: ['index.ts', 'game.ts', 'world.ts'],
  realtime: ['index.ts'],
};

export async function validateRequiredFiles(
  cwd: string,
  backend: ValidatedBackend | 'next',
  config: { paths?: { rules?: string; ui?: string } },
): Promise<ValidationResult> {
  const rulesDir = resolveRulesDir(cwd, config);
  const required = [
    'boardsmith.json',
    'package.json',
    ...RULES_FILES[backend].map((file) => posixRelative(cwd, join(rulesDir, file))),
    ...(backend === 'next' ? [] : uiFilesRequired(cwd, backend, config)),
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

export function buildChoiceCardinalityResult(
  findings: UnboundedChoiceStep[],
  backend: ChoiceCardinalityBackend,
): ValidationResult {
  if (findings.length === 0) {
    return {
      name: 'Choice cardinality',
      passed: true,
      message: 'No choice step offers an unshaped list.',
    };
  }

  return {
    name: 'Choice cardinality',
    passed: false,
    severity: 'warning',
    message:
      `${findings.length} choice step(s) offer more than ${MAX_FLAT_CHOICE_CANDIDATES} options ` +
      `as one flat list. The Action Panel presents choices as a hierarchy a person walks — ` +
      `it has no search box and no typed input, so a list this long has no way to be read.`,
    details: findings.map((step) => describeUnboundedChoiceStep(step, backend)),
  };
}

export function buildLevelButtonsResult(crowded: CrowdedLevel[]): ValidationResult {
  if (crowded.length === 0) {
    return {
      name: 'Start buttons per level',
      passed: true,
      message: `No Action Panel level shows more than ${MAX_LEVEL_BUTTONS} start buttons.`,
    };
  }
  return {
    name: 'Start buttons per level',
    passed: false,
    message:
      `${crowded.length} Action Panel level(s) show more than ${MAX_LEVEL_BUTTONS} start buttons that are not ` +
      `in a group. A player reads every button of a level to find the one they want, so a level holds ` +
      `${MAX_LEVEL_BUTTONS} at most.`,
    details: crowded.map(describeCrowdedLevel),
  };
}

// A game that cannot be loaded or driven is a warning that the check could not run, never a pass (#306).
export async function validateChoiceCardinality(rules: ProjectRules, isWorld: boolean): Promise<ValidationResult[]> {
  const spinner = ora('Checking choice cardinality and start buttons per level...').start();

  try {
    const audit = isWorld ? await auditWorld(rules) : await auditTable(await rules.load());

    const results = [buildChoiceCardinalityResult(audit.unbounded, isWorld ? 'world' : 'table'), buildLevelButtonsResult(audit.crowded)];
    if (results.every((result) => result.passed)) spinner.succeed('Choice cardinality and start buttons per level OK');
    else spinner.warn(`Found: ${results.filter((result) => !result.passed).map((result) => result.name).join(', ')}`);
    return results;
  } catch (error) {
    spinner.warn('Choice cardinality and start buttons per level: could not run');
    const reason = `${(error as Error).message.replace(/\.$/, '')}. Fix that and run boardsmith validate again.`;
    return [
      { name: 'Choice cardinality', passed: false, severity: 'warning', message: `This check could not run, so your choice lists were not checked. Reason: ${reason}` },
      { name: 'Start buttons per level', passed: false, severity: 'warning', message: `This check could not run, so your Action Panel levels were not counted. Reason: ${reason}` },
    ];
  }
}

// A world runner refuses rules built on another engine copy (#283), so the audit comes out of the rules' own bundle.
function auditWorld(rules: ProjectRules): Promise<ChoiceAudit> {
  return withProjectBundle(
    rules,
    'world-cardinality',
    (cliSourceFile) => [
      `export { auditWorldChoiceCardinality } from ${JSON.stringify(cliSourceFile('lib/choice-cardinality.ts'))};`,
    ],
    (bundle) => {
      const audit = bundle.auditWorldChoiceCardinality as typeof auditWorldChoiceCardinality;
      return audit(bundle.gameDefinition, { seed: 'choice-cardinality' });
    },
  );
}

function auditTable(gameDefinition: GameDefinition): Promise<ChoiceAudit> {
  if (gameDefinition.minPlayers === undefined) {
    throw new Error('your gameDefinition declares no minPlayers, so there is no seat count to play it at');
  }
  return auditChoiceCardinality(gameDefinition.gameClass as new (options: GameOptions) => Game, {
    seed: 'choice-cardinality',
    games: 2,
    players: gameDefinition.minPlayers,
    timeout: 5000,
  });
}

// A fresh directory per call because .boardsmith is shared with a running dev server and other validates (#543).
async function loadProjectRules(rules: ProjectRules): Promise<GameDefinition> {
  return withProjectBundle(rules, 'simulate', () => [], async (bundle) => bundle.gameDefinition);
}

export interface ProjectRules {
  cwd: string;
  config: ProjectConfig;
  load(): Promise<GameDefinition>;
}

export function projectRules(cwd: string, config: ProjectConfig): ProjectRules {
  let loading: Promise<GameDefinition> | undefined;
  const rules: ProjectRules = { cwd, config, load: () => (loading ??= loadProjectRules(rules)) };
  return rules;
}

async function withProjectBundle<T>(
  { cwd, config }: ProjectRules,
  name: string,
  exports: (cliSourceFile: (pathUnderCli: string) => string) => string[],
  use: (bundle: { gameDefinition: GameDefinition } & Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const rulesPath = resolveRulesDir(cwd, config);
  return withCommandBuildDir(cwd, 'validate', async (tempDir) => {
    const { importRuntimeBundle, cliSourceFile } = await import('./game-runtime.js');
    const bundle = await importRuntimeBundle({
      rulesPath,
      tempDir,
      name,
      context: getProjectContext(cwd),
      gameOptions: config.gameOptions,
      exports: exports((pathUnderCli) => toPosix(cliSourceFile(pathUnderCli))),
    });
    return use(bundle);
  });
}

export function checkRulesAgreement(
  config: Record<string, unknown>,
  gameDefinition: GameDefinition,
): ValidationResult {
  const backend = config.backend;
  if (backend !== 'table' && backend !== 'world') {
    return {
      name: RULES_AGREEMENT,
      passed: true,
      message: 'Skipped until "backend" is fixed (see Metadata): the agreement depends on which backend the game runs.',
    };
  }
  return agreementResult(capabilityContradictions({ backend, definition: gameDefinition, declared: config }));
}

const RULES_AGREEMENT = 'Rules agree with boardsmith.json';

function agreementResult(contradictions: string[]): ValidationResult {
  if (contradictions.length === 0) {
    return { name: RULES_AGREEMENT, passed: true, message: 'Your rules and boardsmith.json agree.' };
  }
  return {
    name: RULES_AGREEMENT,
    passed: false,
    message: `${contradictions.length} disagreement(s) between your compiled rules and boardsmith.json. boardsmith build refuses these too.`,
    details: contradictions,
  };
}

async function validateRulesAgreement(rules: ProjectRules): Promise<ValidationResult> {
  const spinner = ora('Checking rules against boardsmith.json...').start();
  let result: ValidationResult;
  try {
    const gameDefinition = await rules.load();
    result = checkRulesAgreement(rules.config, gameDefinition);
  } catch (error) {
    spinner.fail('Rules could not be loaded');
    return {
      name: 'Rules agree with boardsmith.json',
      passed: false,
      message: `Your rules could not be loaded and constructed, so they could not be checked against boardsmith.json: ${(error as Error).message}. Fix that error and run boardsmith validate again.`,
    };
  }

  if (result.passed) spinner.succeed('Rules agree with boardsmith.json');
  else spinner.fail('Rules and boardsmith.json disagree');
  return result;
}

export function checkBot(gameDefinition: Pick<GameDefinition, 'bot' | 'maxPlayers'>): ValidationResult {
  const name = 'Bot';
  if (shipsBot(gameDefinition)) {
    return { name, passed: true, message: 'Your game ships a bot for the seats no one has taken.' };
  }
  if (gameDefinition.maxPlayers === 1) {
    return { name, passed: true, message: 'Your game seats one player, so no seat is ever left for a bot.' };
  }
  return {
    name,
    passed: false,
    message:
      'Your gameDefinition has no `bot`. Every seat no one has taken is played by a bot, so without one this game ' +
      'cannot be played until enough people join. Run /bs-build-bot in Claude Code to write one, then run boardsmith validate again.',
  };
}

async function validateBot(rules: ProjectRules): Promise<ValidationResult> {
  const spinner = ora('Checking for a bot...').start();
  let result: ValidationResult;
  try {
    result = checkBot(await rules.load());
  } catch (error) {
    spinner.fail('Rules could not be loaded');
    return {
      name: 'Bot',
      passed: false,
      message: `Your rules could not be loaded, so their bot could not be checked: ${(error as Error).message}. Fix that error and run boardsmith validate again.`,
    };
  }
  if (result.passed) spinner.succeed(result.message);
  else spinner.fail('No bot');
  return result;
}

export async function validateWorldFixtures(rules: ProjectRules): Promise<ValidationResult> {
  const name = 'World fixtures started by tests';
  const spinner = ora('Checking every world fixture is started by a test...').start();
  let declared: string[];
  try {
    declared = Object.keys((await rules.load()).world?.fixtures ?? {});
  } catch (error) {
    spinner.fail('Rules could not be loaded');
    return {
      name,
      passed: false,
      message: `Your rules could not be loaded, so their world fixtures could not be checked: ${(error as Error).message}. Fix that error and run boardsmith validate again.`,
    };
  }
  const unstarted = declared.length === 0 ? [] : await unstartedFixtures(rules.cwd, declared);
  if (unstarted.length === 0) {
    spinner.succeed(name);
    const message = declared.length === 0 ? 'This world declares no fixtures.' : 'A test starts a world from every fixture it declares.';
    return { name, passed: true, message };
  }
  spinner.fail(name);
  return {
    name,
    passed: false,
    message:
      `No test starts a world from ${unstarted.length === 1 ? 'this fixture' : 'these fixtures'}: ` +
      `${unstarted.map((one) => JSON.stringify(one)).join(', ')}. A host can start a new world from any fixture the ` +
      `bundle declares, and nothing else runs one. For each, add a test that starts a world from it with ${FIXTURE_FORMS}, ` +
      'and checks the state it builds.',
  };
}

// Sprite data from plain JS or JSON is not type-checked, and a sprite missing a size renders as an empty card with no message.
export function checkSpriteImages(gameDefinition: GameDefinition, colorPalette: unknown): ValidationResult {
  const name = 'Sprite images';
  const { builds, refusal } = tableBuilds(gameDefinition, 'to check every sprite it creates');
  if (refusal !== undefined) return { name, passed: false, message: `Sprite images were not checked: ${refusal}` };
  const problems = new Map<string, SpriteProblem>();
  const failedBuilds: string[] = [];
  let built = 0;
  for (const build of builds) {
    const game = startedGame(gameDefinition, colorPalette, build, failedBuilds);
    if (game === undefined) continue;
    built += 1;
    addSpriteProblems(game, build, problems);
  }
  if (problems.size === 0 && failedBuilds.length === 0) return { name, passed: true, message: 'Every sprite has its size and its sheet size.' };
  const message = [
    problems.size > 0 ? `${problems.size} sprite image(s) are missing a size, so they would draw as empty elements.` : '',
    failedBuilds.length > 0 ? `${failedBuilds.length} table(s) could not be built or started, so their sprites were not all checked.` : '',
  ].filter(Boolean).join(' ');
  return { name, passed: false, message, details: [...[...problems.values()].map((p) => describeSpriteProblem(p, built)), ...failedBuilds] };
}

interface SpriteProblem {
  image: string;
  reason: string;
  builds: TableBuild[];
}

function addSpriteProblems(game: Game, build: TableBuild, problems: Map<string, SpriteProblem>): void {
  for (const element of [game, ...game.all(), ...game.pile.all()]) {
    for (const { image, reason } of spriteProblemsOf(element)) {
      const key = JSON.stringify([image, reason]);
      const problem = problems.get(key) ?? { image, reason, builds: [] };
      if (!problem.builds.includes(build)) problem.builds.push(build);
      problems.set(key, problem);
    }
  }
}

function describeSpriteProblem({ image, reason, builds }: SpriteProblem, tables: number): string {
  const only = builds.length < tables ? ` (only ${builds.map(describeBuild).join('; ')})` : '';
  return `${image}${only}: ${reason}`;
}

function startedGame(gameDefinition: GameDefinition, colorPalette: unknown, build: TableBuild, failures: string[]) {
  let game;
  try {
    game = constructBuild(gameDefinition, colorPalette, build, 'sprite-images');
  } catch (error) {
    failures.push(`Building this game ${describeBuild(build)} threw: ${(error as Error).message}`);
    return undefined;
  }
  try {
    if (game.getFlow() !== undefined) game.startFlow();
  } catch (error) {
    failures.push(`Starting this game's flow ${describeBuild(build)} threw: ${(error as Error).message}`);
  }
  return game;
}

function spriteProblemsOf(element: GameElement): Array<{ image: string; reason: string }> {
  // Never by its place in the tree, which moves with the seat count and the options (#1303).
  const label = element.name === undefined
    ? `An unnamed ${element.constructor.name}`
    : `${element.constructor.name} '${element.name}'`;
  const images: Array<[string, unknown]> = [['$image', element.$image]];
  for (const [side, image] of Object.entries(element.$images ?? {})) images.push([`$images.${side}`, image]);
  return images.flatMap(([where, image]) => {
    try {
      parseImageInfo(image);
      return [];
    } catch (error) {
      return [{ image: `${label}, ${where}`, reason: (error as Error).message }];
    }
  });
}

export async function validateSpriteImages(rules: ProjectRules): Promise<ValidationResult> {
  const spinner = ora('Checking sprite images...').start();
  let gameDefinition: GameDefinition;
  try {
    gameDefinition = await rules.load();
  } catch (error) {
    spinner.fail('Sprite images could not be checked');
    return {
      name: 'Sprite images',
      passed: false,
      message: `Sprite images were not checked: your rules could not be loaded: ${(error as Error).message.replace(/\.$/, '')}. Fix that and run boardsmith validate again.`,
    };
  }
  let result: ValidationResult;
  try {
    result = checkSpriteImages(gameDefinition, rules.config.colorPalette);
  } catch (error) {
    spinner.fail('Sprite images could not be checked');
    return {
      name: 'Sprite images',
      passed: false,
      message: `Sprite images were not checked: reading the built game's elements threw: ${(error as Error).message.replace(/\.$/, '')}. Fix that and run boardsmith validate again.`,
    };
  }
  if (result.passed) spinner.succeed('Sprite images OK');
  else spinner.fail('Sprite images are not all usable');
  return result;
}
