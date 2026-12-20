import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { styleText } from 'node:util';

import { availableParallelism } from 'node:os';
import { gameSeed, type GameMetricSummary, type SingleGameResult } from '../../sim/play-game.js';
import type { SimulatedGame } from '../../sim/policies.js';
import { buildReport, formatReport, formatComparison, reportCsv, type PlayerCountReport } from '../../sim/report.js';
import { cliSourceFile, importRuntimeBundle, UnimportedRedirectError } from './game-runtime.js';
import { toPosix } from '../lib/posix-path.js';
import { getProjectContext } from '../lib/project-context.js';
import { seatPolicies, type ShardRequest, type SimulationBundle } from '../lib/sim-shard.js';
import { playOnWorkers } from '../lib/sim-workers.js';
import { buildVariants, parseCompare, type CompareDimension, type Variant } from '../lib/sim-variants.js';
import { parseGameOptionFlags } from './dev.js';
import { declaredGameOptionsOf, selectDesignerGameOptions, type GameOptionSelection } from '../../session/game-option-selection.js';
import type { GameOptionDefinition } from '../../session/types.js';
import { requireGameProject, resolveRulesDir, requireRulesIndex } from '../lib/game-project.js';
import { simulateReplayCommand } from '../lib/replay-command.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { parsePositiveWholeNumber } from '../../utils/positive-whole-number.js';

interface SimulateOptions {
  games: string;
  seed?: string;
  replay?: string;
  players?: string;
  json?: boolean;
  csv?: boolean;
  gameOption?: string[];
  policy?: string[];
  compare?: string[];
  jobs?: string;
}

interface BoardSmithConfig {
  paths?: {
    rules?: string;
  };
  gameOptions?: unknown;
}

// A report run has no wall-clock limit, so a hung game is cut off by action count.
const MAX_ACTIONS = 10000;

// Simulating only the defaults hides a game's worst case, usually behind an option; designer-only options are set here too (#687).
export function resolveSimulationGameOptions(
  declaredOptions: Record<string, GameOptionDefinition> | undefined,
  rawFlags: string[] | undefined,
): GameOptionSelection {
  return selectDesignerGameOptions(declaredOptions, parseGameOptionFlags(rawFlags));
}

export function parsePlayerCounts(
  raw: string | undefined,
  game: { minPlayers?: number; maxPlayers?: number },
): number[] {
  const { minPlayers, maxPlayers } = game;
  if (raw === undefined) {
    if (minPlayers === undefined || maxPlayers === undefined) {
      throw new Error('This game declares no minPlayers and maxPlayers, so name the player counts with --players (e.g. --players 2,4).');
    }
    return Array.from({ length: maxPlayers - minPlayers + 1 }, (_, i) => minPlayers + i);
  }
  const counts = raw.split(',').map((part) => {
    const count = parsePositiveWholeNumber('--players', part);
    if ((minPlayers !== undefined && count < minPlayers) || (maxPlayers !== undefined && count > maxPlayers)) {
      throw new Error(`--players ${count} is outside this game's range of ${minPlayers} to ${maxPlayers} players.`);
    }
    return count;
  });
  const repeated = counts.find((count, i) => counts.indexOf(count) !== i);
  if (repeated !== undefined) throw new Error(`--players names ${repeated} more than once, got "${raw}".`);
  return counts;
}

type GameStatus = 'complete' | 'stuck' | 'error';

export interface PerGameReport {
  index: number;
  seed: string;
  players: number;
  status: GameStatus;
  turns: number;
  winner: number[] | null;
  error?: string;
  productionOnly?: true;
}

export interface RunSimulationResult {
  baseSeed: string;
  failing: PerGameReport[];
  report: PlayerCountReport[] | null;
  games: Array<{ winners: number[]; metrics: GameMetricSummary }>;
}

export interface RunSimulationOptions {
  gamesPerCount: number;
  playerCounts: number[];
  seed?: string;
  policyFlags?: readonly string[];
  maxActions?: number;
  gameOptions?: Record<string, unknown>;
  jobs: number;
}

const PRODUCTION_ONLY =
  'This game fails only in production mode: played again in development mode, it finished, so --replay cannot show it. ' +
  'That usually means game code changes state inside a callback that only describes the game ' +
  '(a choices, condition or filter callback), which production mode caches.';

function failure(g: SingleGameResult, inDevMode: SingleGameResult | undefined): Pick<PerGameReport, 'error' | 'productionOnly'> {
  if (inDevMode?.completed) return { error: [g.error, PRODUCTION_ONLY].filter(Boolean).join(' '), productionOnly: true };
  const error = inDevMode?.error ?? g.error;
  return error === undefined ? {} : { error };
}

function toPerGameReport(g: SingleGameResult, index: number, inDevMode?: SingleGameResult): PerGameReport {
  const status: GameStatus = g.completed ? 'complete' : g.stuck ? 'stuck' : 'error';
  return {
    index,
    seed: g.seed,
    players: g.playerCount,
    status,
    turns: g.actionCount,
    winner: g.winners ?? null,
    ...failure(g, inDevMode),
  };
}

function shardRequest(
  games: ShardRequest['games'],
  options: Pick<RunSimulationOptions, 'policyFlags' | 'gameOptions' | 'maxActions'>,
): ShardRequest {
  return { games, policyFlags: options.policyFlags ?? [], gameOptions: options.gameOptions ?? {}, maxActions: options.maxActions ?? MAX_ACTIONS };
}

export async function runSimulation(rules: LoadedSimulation, options: RunSimulationOptions): Promise<RunSimulationResult> {
  const baseSeed = options.seed ?? crypto.randomUUID();
  const games = options.playerCounts.flatMap((players) =>
    Array.from({ length: options.gamesPerCount }, (_, i) => ({ seed: gameSeed(baseSeed, players, i), players })),
  );
  const played = await playOnWorkers(rules.bundlePath, shardRequest(games, options), options.jobs, 'production');
  const failed = [...played.keys()].filter((i) => !played[i].completed);
  const inDevMode = await playOnWorkers(rules.bundlePath, shardRequest(failed.map((i) => games[i]), options), options.jobs, 'development');
  const failing = failed.map((i, n) => toPerGameReport(played[i], i, inDevMode[n]));
  const results = played.map((g) => ({ winners: g.winners ?? [], metrics: g.metrics }));
  return { baseSeed, failing, games: results, report: failing.length > 0 ? null : buildReport(rules.gameDefinition.metrics, played) };
}

interface RunReplayOptions {
  seed: string;
  players: number;
  policyFlags?: readonly string[];
  gameOptions?: Record<string, unknown>;
}

export async function runReplay(rules: LoadedSimulation, options: RunReplayOptions): Promise<RunSimulationResult> {
  const [game] = await playOnWorkers(rules.bundlePath, shardRequest([{ seed: options.seed, players: options.players }], options), 1, 'development');
  const failing = game.completed ? [] : [toPerGameReport(game, 0)];
  const games = [{ winners: game.winners ?? [], metrics: game.metrics }];
  return { baseSeed: options.seed, failing, games, report: failing.length > 0 ? null : buildReport(rules.gameDefinition.metrics, [game]) };
}

export type LoadedSimulation = SimulationBundle & {
  gameDefinition: SimulatedGame;
  bundlePath: string;
};

export async function loadSimulation(
  cwd: string,
  rulesPath: string,
  tempDir: string,
  gameOptions: unknown,
  name = 'simulate',
  redirects?: ReadonlyMap<string, string>,
): Promise<LoadedSimulation> {
  const simIndex = join(cwd, 'src', 'sim', 'index.ts');
  const hasSim = existsSync(simIndex);
  try {
    const module = await importRuntimeBundle({
      rulesPath,
      tempDir,
      name,
      context: getProjectContext(cwd),
      gameOptions,
      exports: [
        `export { playShard } from ${JSON.stringify(toPosix(cliSourceFile('lib/sim-shard.ts')))};`,
        ...(hasSim ? [`export { policies } from ${JSON.stringify(toPosix(simIndex))};`] : []),
      ],
      redirects,
    });
    return module as unknown as LoadedSimulation;
  } catch (error) {
    if (error instanceof UnimportedRedirectError) {
      const files = error.files.map((file) => toPosix(relative(cwd, file))).join(' and ');
      throw new Error(
        `--compare ${files}: the rules never import it, so playing another file in its place would change nothing. ` +
          'Name a data file the rules import (a CSV through ?raw, for example).',
      );
    }
    // Thrown, not printed (#240): cli.ts renders it as one line, where printing the error showed its stack and internal paths.
    throw new Error(
      `Failed to load this game's rules${hasSim ? ' and src/sim/index.ts' : ''}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

interface PlannedVariant extends Variant {
  rules: LoadedSimulation;
  gameOptions: Record<string, unknown>;
}

interface VariantRun {
  variant: PlannedVariant;
  result: RunSimulationResult;
}

async function planVariants(
  base: LoadedSimulation,
  variants: Variant[],
  playerCounts: number[],
  bundle: (name: string, redirects: ReadonlyMap<string, string>) => Promise<LoadedSimulation>,
  cwd: string,
): Promise<PlannedVariant[]> {
  const bundles = new Map<string, LoadedSimulation>([['{}', base]]);
  const planned: PlannedVariant[] = [];
  for (const variant of variants) {
    const key = JSON.stringify(variant.data);
    let rules = bundles.get(key);
    if (rules === undefined) {
      const redirects = new Map(Object.entries(variant.data).map(([file, replacement]) => [resolve(cwd, file), resolve(cwd, replacement)]));
      rules = await bundle(`simulate-${bundles.size}`, redirects);
      bundles.set(key, rules);
    }
    const gameOptions = resolveSimulationGameOptions(declaredGameOptionsOf(rules.gameDefinition), variant.gameOptionFlags);
    for (const count of playerCounts) seatPolicies(variant.policyFlags, rules.policies, count);
    planned.push({ ...variant, rules, gameOptions });
  }
  return planned;
}

function parseJobs(raw: string | undefined): number {
  return raw === undefined ? availableParallelism() : parsePositiveWholeNumber('--jobs', raw);
}

interface RunFlags {
  gamesPerCount: number;
  jobs: number;
  dimensions: CompareDimension[];
  seed: string;
}

function parseRunFlags(options: SimulateOptions): RunFlags {
  return {
    gamesPerCount: parsePositiveWholeNumber('--games', options.games),
    jobs: parseJobs(options.jobs),
    dimensions: parseCompare(options.compare),
    seed: options.replay ?? options.seed ?? crypto.randomUUID(),
  };
}

async function planRun(
  cwd: string,
  options: SimulateOptions,
  flags: RunFlags,
  base: LoadedSimulation,
  bundle: (name: string, redirects: ReadonlyMap<string, string>) => Promise<LoadedSimulation>,
): Promise<{ playerCounts: number[]; variants: PlannedVariant[] }> {
  const playerCounts = parsePlayerCounts(options.players, base.gameDefinition);
  if (options.replay !== undefined && playerCounts.length !== 1) {
    throw new Error(`--replay plays one game, so --players must name its one player count, got "${options.players ?? ''}".`);
  }
  const run = { cwd, policyFlags: options.policy ?? [], gameOptionFlags: options.gameOption ?? [] };
  const wanted = buildVariants(flags.dimensions, run, declaredGameOptionsOf(base.gameDefinition));
  if (options.replay !== undefined && wanted.length !== 1) {
    throw new Error('--replay plays one game, so each --compare must give it one value.');
  }
  return { playerCounts, variants: await planVariants(base, wanted, playerCounts, bundle, cwd) };
}

function runVariant(variant: PlannedVariant, options: SimulateOptions, flags: RunFlags, playerCounts: number[]): Promise<RunSimulationResult> {
  const { rules, policyFlags, gameOptions } = variant;
  if (options.replay !== undefined) {
    return runReplay(rules, { seed: flags.seed, players: playerCounts[0], policyFlags, gameOptions });
  }
  return runSimulation(rules, {
    gamesPerCount: flags.gamesPerCount,
    playerCounts,
    seed: flags.seed,
    policyFlags,
    gameOptions,
    jobs: flags.jobs,
  });
}

function runJson(options: SimulateOptions, flags: RunFlags, playerCounts: number[], runs: VariantRun[]): string {
  const run = { seed: flags.seed, gamesPerCount: options.replay === undefined ? flags.gamesPerCount : 1, players: playerCounts };
  if (flags.dimensions.length === 0) {
    const [{ variant, result }] = runs;
    const plain = { run: { ...run, policies: variant.policyFlags, gameOptions: variant.gameOptions }, games: result.failing, report: result.report };
    return JSON.stringify(plain, null, 2);
  }
  const variants = runs.map(({ variant, result }) => ({
    label: variant.label,
    policies: variant.policyFlags,
    gameOptions: variant.gameOptions,
    data: variant.data,
    games: result.failing,
    report: result.report,
  }));
  return JSON.stringify({ run: { ...run, compare: flags.dimensions }, variants }, null, 2);
}

export async function simulateCommand(options: SimulateOptions): Promise<void> {
  const cwd = process.cwd();

  const configPath = requireGameProject(cwd);

  const config: BoardSmithConfig = JSON.parse(readFileSync(configPath, 'utf-8'));
  const rulesPath = resolveRulesDir(cwd, config);
  requireRulesIndex(rulesPath);

  let flags: RunFlags;
  try {
    flags = parseRunFlags(options);
  } catch (error) {
    console.error(styleText('red', (error as Error).message));
    process.exitCode = 1;
    return;
  }

  const outcome = await withCommandBuildDir(cwd, 'simulate', async (tempDir) => {
    const bundle = (name: string, redirects?: ReadonlyMap<string, string>) => loadSimulation(cwd, rulesPath, tempDir, config.gameOptions, name, redirects);
    const base = await bundle('simulate');
    let plan: Awaited<ReturnType<typeof planRun>>;
    try {
      plan = await planRun(cwd, options, flags, base, bundle);
    } catch (error) {
      console.error(styleText('red', (error as Error).message));
      return undefined;
    }
    const runs: VariantRun[] = [];
    for (const variant of plan.variants) runs.push({ variant, result: await runVariant(variant, options, flags, plan.playerCounts) });
    return { playerCounts: plan.playerCounts, runs };
  });
  if (outcome === undefined) {
    process.exitCode = 1;
    return;
  }
  const { playerCounts, runs } = outcome;
  if (options.json) {
    console.log(runJson(options, flags, playerCounts, runs));
  } else {
    const heading = options.replay !== undefined ? `Replay of game seed ${flags.seed}:` : `Simulation Results (seed: ${flags.seed}):`;
    printResult(heading, runs, flags.dimensions.length > 0, options.csv === true);
  }
  process.exitCode = runs.some(({ result }) => result.failing.length > 0) ? 1 : 0;
}

function printFailures(print: (line: string) => void, { variant, result }: VariantRun, compared: boolean): void {
  if (compared && result.failing.length > 0) print(styleText('bold', `Variant ${variant.label}:`));
  for (const g of result.failing) {
    print(styleText('red', `Game ${g.index} ${g.status} (seed ${g.seed}) after ${g.turns} action(s).`));
    if (g.error) print(styleText('dim', `  ${g.error}`));
    if (g.productionOnly) continue;
    const replay = simulateReplayCommand({ seed: g.seed, playerCount: g.players }, variant.gameOptions, variant.policyFlags, variant.data);
    print(styleText('dim', `  Replay: ${replay}`));
  }
}

function printResult(heading: string, runs: VariantRun[], compared: boolean, csv: boolean): void {
  const reports = runs.flatMap(({ variant, result }) => (result.report === null ? [] : [{ variant: variant.label, report: result.report }]));
  const finished = reports.length === runs.length;
  if (csv && finished) {
    console.log(reportCsv(reports));
    return;
  }
  const print = csv ? console.error : console.log;
  if (!csv) {
    console.log(styleText('cyan', `\n${heading}\n`));
    if (runs.length > 1) {
      console.log('Variants (each difference is from variant 1):');
      runs.forEach(({ variant }, i) => console.log(`  ${i + 1}  ${variant.label}`));
      console.log('');
    }
  }
  for (const run of runs) printFailures(print, run, compared);
  if (!finished) {
    const unfinished = runs.reduce((sum, { result }) => sum + result.failing.length, 0);
    print(styleText('bold', `\n${unfinished} game(s) did not finish, so no statistics are reported.\n`));
    return;
  }
  console.log(compared ? formatComparison(reports) : formatReport(reports[0].report));
}
