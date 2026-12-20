import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { build as viteBuild } from 'vite';
import { styleText } from 'node:util';
import ora, { type Ora } from 'ora';
import { ENGINE_CONTRACT, ENGINE_REVISION, PLATFORM_PROTOCOL_VERSION, RULES_WIRE_MEMBERS, RULES_WIRE_VERSION } from '../../contract/index.js';
import { buildNextBundle, buildServerBundle, buildSoloSurface, buildTutorialSurface, loadGameDefinition, loadNextGame, loadRealtimeGame } from './game-runtime.js';
import { getProjectContext } from '../lib/project-context.js';
import { buildCli, CLI_ENTRY, CLI_OUTFILE } from '../lib/build-cli.js';
import { resolveUserPath } from '../lib/user-path.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { realtimePagePath, requireGameProjectManifests, requireRulesIndex, requireProjectUi, resolveRulesDir, tableUiState } from '../lib/game-project.js';
import { ensureWorldEntry, WORLD_ENTRY_HTML } from '../lib/world-entry.js';
import { NEXT_BOARD, NEXT_TUTORIAL, nextPageConfig, nextPageFile, nextPages, strayPageProblem } from '../lib/next-page.js';
import { listFiles } from '../lib/source-files.js';
import { coverArtPaths } from '../lib/cover-art.js';
import { unknownKeyMessages } from '../lib/config-schema.js';
import { browserFloorCheck, floorBuildOptions, floorEsbuildOptions } from '../lib/browser-floor.js';
import { inlinedGameTheme } from '../lib/game-theme.js';
import { parseGameOptionList } from '../../session/game-option-selection.js';
import { mergePlayerOptions } from '../lib/player-options.js';
import { readWorldDefinition, type WorldDefinition } from '../../world/index.js';
import type { GameBackend, GameDefinition } from '../../session/index.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { GameRules, NextManifest } from '../../next/index.js';
import type { Seating } from '../../next/manifest.js';
import { REALTIME_PROTOCOL_VERSION, type InputValue } from '../../realtime/protocol.js';
import {
  GAME_BACKENDS,
  capabilityContradictions,
  firstTurnTipProblem,
  isGameBackend,
  resolveCapabilities,
  resolveFirstTurnTip,
  maxWatchSecondsProblem,
  timePerTurnProblem,
} from '../../session/index.js';

interface BuildOptions {
  outDir?: string;
}

// No default: a fallback version once labelled eleven catalogue games as versions they were not (ShufflewickPub #240).
function resolveGameVersion(
  config: Record<string, unknown>,
  pkg: Record<string, unknown>,
): string {
  if (config.version !== undefined) {
    throw new Error(
      `boardsmith.json declares "version": ${JSON.stringify(config.version)}, but a game's version comes only `
      + `from package.json (currently ${JSON.stringify(pkg.version ?? null)}). `
      + 'Delete the "version" key from boardsmith.json so the two can never disagree.',
    );
  }
  const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (version === '') {
    throw new Error(
      'Cannot determine the game version: package.json has no usable "version" field. '
      + 'package.json is the one place a game states its version, and it is what `boardsmith publish` '
      + 'sends to the platform. Add one to package.json, e.g. "version": "1.0.0".',
    );
  }
  return version;
}

// No default: a default backend is one nobody chose, and each holds state in its own way.
export function readBackend(config: Record<string, unknown>): GameBackend {
  const declared = config.backend;
  if (isGameBackend(declared)) return declared;
  const named = GAME_BACKENDS.map((backend) => `"${backend}"`).join(' or ');
  throw new Error(
    `boardsmith.json must declare a "backend": ${named}. `
    + '"table" holds the whole element tree resident, snapshots per action, and keeps history, '
    + 'undo, bots and spectators; "world" keeps only named partitions resident, checkpoints what '
    + 'a command dirtied, and runs continuously; "realtime" runs in every player\'s browser in step '
    + 'with a relay, many steps a second, with no server rules. '
    + (declared === undefined
      ? 'It has no default: what a game may promise its players follows from it.'
      : `Got ${JSON.stringify(declared)}, which is not a backend this engine runs.`),
  );
}

// From the compiled rules and the building engine, never boardsmith.json: the platform checks the manifest's copy, so a hand-written one could disagree (#194).
function deriveWorldBlock(world: WorldDefinition): {
  maxPlayers: number;
  stateVersion: number;
  migratesFrom?: number;
  fixtures?: string[];
  formatHash: string;
} {
  const declared = readWorldDefinition({ world });
  const fixtureNames = Object.keys(declared.fixtures ?? {});
  return {
    maxPlayers: declared.maxPlayers,
    stateVersion: declared.stateVersion ?? 0,
    ...(declared.migration === undefined ? {} : { migratesFrom: declared.migration.from }),
    ...(fixtureNames.length === 0 ? {} : { fixtures: fixtureNames }),
    // The bundle carries the building engine (#1948), so its stored partition format is this one; a host checks it without loading the bundle (#1964).
    formatHash: ENGINE_CONTRACT.formatHash,
  };
}

function checkConfig(config: Record<string, unknown>): void {
  const unknownKeys = unknownKeyMessages(config);
  if (unknownKeys.length > 0) throw new Error(unknownKeys.join('\n\n'));
  const timePerTurn = timePerTurnProblem(config.defaultTimePerTurn);
  if (timePerTurn !== undefined) throw new Error(timePerTurn);
  const maxWatch = maxWatchSecondsProblem(config.maxWatchSeconds);
  if (maxWatch !== undefined) throw new Error(maxWatch);
}

// What a boardsmith/next game states in its rules, and the field that states it: a second copy in boardsmith.json could disagree.
const STATED_IN_RULES: Readonly<Record<string, string>> = { displayName: 'name', gameOptions: 'options' };

// Table-engine settings a boardsmith/next game has no use for yet, refused rather than published unread.
const NOT_IN_NEXT: Readonly<Record<string, string>> = { playerOptions: 'per-player options', colorPalette: 'per-player colours' };

// How the platform seats the game, by the backend boardsmith.json declares, which must be the one the rules declare.
function nextSeating(config: Record<string, unknown>, game: GameRules<unknown>): Seating {
  const backend = game.world === true ? 'world' : 'table';
  if (config.backend !== backend) {
    const declared = backend === 'world' ? 'world' : 'game';
    const fix = backend === 'world' ? '' : ', or declare the world with `rulesFor(schema).world`';
    throw new Error(`boardsmith.json declares "backend": ${JSON.stringify(config.backend)}, but the rules declare a ${declared} with \`rulesFor(schema).${declared}\`. Declare "backend": "${backend}" in boardsmith.json${fix}.`);
  }
  if (backend === 'world') {
    if (Object.hasOwn(config, 'gameOptions')) throw new Error('boardsmith.json declares "gameOptions", but a world has no options. Delete it from boardsmith.json.');
    return { backend, world: { maxPlayers: game.players.max } };
  }
  const options = Object.entries(game.options).map(([id, option]) => ({ id, ...option }));
  return { backend, playerCount: { min: game.players.min, max: game.players.max }, ...(options.length === 0 ? {} : { gameOptions: options }) };
}

function refuseStatedTwice(config: Record<string, unknown>): void {
  for (const [key, field] of Object.entries(STATED_IN_RULES)) {
    if (Object.hasOwn(config, key)) throw new Error(`boardsmith.json declares "${key}", which this game states in its rules as \`${field}\`. Delete it from boardsmith.json.`);
  }
  for (const [key, what] of Object.entries(NOT_IN_NEXT)) {
    if (Object.hasOwn(config, key)) throw new Error(`boardsmith.json declares "${key}", but a game written with boardsmith/next has no ${what} yet. Delete it from boardsmith.json.`);
  }
}

// Everything the definition states comes from it, so the author writes each once (#2052); no version, which the platform assigns (#2071).
export function deriveNextManifest(config: Record<string, unknown>, game: GameRules<unknown>): NextManifest & Record<string, unknown> {
  checkConfig(config);
  const seating = nextSeating(config, game);
  refuseStatedTwice(config);
  const tipProblem = firstTurnTipProblem(config.firstTurnTip);
  if (tipProblem !== undefined) throw new Error(tipProblem);
  const { agents: _agents, platforms: _platforms, publisher: _publisher, firstTurnTip, ...rest } = config;
  const owned: NextManifest = {
    displayName: game.name,
    ...seating,
    ...(typeof firstTurnTip === 'string' ? { firstTurnTip: firstTurnTip.trim() } : {}),
    ...(game.bot === undefined ? {} : { bot: true }),
    ...(game.carry === undefined ? {} : { carry: true }),
    engineRevision: ENGINE_REVISION,
    rulesWire: RULES_WIRE_VERSION,
  };
  return { ...rest, ...coverArtPaths(config), buildTime: new Date().toISOString(), ...owned };
}

function publishedGameOptions(list: unknown): unknown[] {
  parseGameOptionList(list);
  return (list as Array<{ designerOnly?: true }>).filter((option) => option.designerOnly !== true);
}

export type ManifestRules =
  | {
    backend: 'table' | 'world';
    definition: Pick<GameDefinition, 'gameClass' | 'minPlayers' | 'maxPlayers' | 'bot' | 'persistence' | 'world' | 'playerOptions' | 'firstTurnTip'>;
  }
  | { backend: 'realtime'; definition: Pick<RealtimeGame<unknown, InputValue>, 'seats'> };

// From code only: a table's minPlayers/maxPlayers or a real-time game's seats; a world has no range, only world.maxPlayers.
function seatRange(rules: ManifestRules): { min: number; max: number } | undefined {
  if (rules.backend === 'realtime') return { min: rules.definition.seats.min, max: rules.definition.seats.max };
  const { minPlayers, maxPlayers } = rules.definition;
  return Number.isInteger(minPlayers) && Number.isInteger(maxPlayers) ? { min: minPlayers!, max: maxPlayers! } : undefined;
}

export function deriveManifest(
  config: Record<string, unknown>,
  pkg: Record<string, unknown>,
  rules: ManifestRules,
  engineRevision: number,
  artifacts: { tableUi: boolean; worldUi: boolean },
): Record<string, unknown> {
  const { backend } = rules;

  const contradictions = capabilityContradictions({ ...rules, declared: config });
  if (contradictions.length > 0) {
    throw new Error(contradictions.join('\n\n'));
  }

  const version = resolveGameVersion(config, pkg);
  checkConfig(config);
  const resolvedTip = rules.backend === 'realtime'
    ? (() => {
        const problem = firstTurnTipProblem(config.firstTurnTip);
        return problem !== undefined ? { problem } : typeof config.firstTurnTip === 'string' ? { tip: config.firstTurnTip.trim() } : {};
      })()
    : resolveFirstTurnTip(config.firstTurnTip, rules.definition.firstTurnTip);
  if (resolvedTip.problem !== undefined) throw new Error(resolvedTip.problem);

  // A missing world surface is an error, never a false flag: a host cannot tell a game without one from a failed deploy (ShufflewickPub #128).
  if (backend === 'world' && !artifacts.worldUi) {
    throw new Error(
      'This project declares "backend": "world" but the build produced no ' + WORLD_ENTRY_HTML
      + ', so a player would have no world surface to load. A world project always emits its '
      + 'entry; if this bundle has none, the build that made it did not run `boardsmith build`.',
    );
  }
  if (backend === 'table' && artifacts.worldUi) {
    throw new Error(
      'This project has a world.html entry but boardsmith.json declares "backend": "table", so '
      + 'nothing could ever mount it. Set "backend": "world" and export a `world` block from your '
      + 'gameDefinition, or delete world.html.',
    );
  }
  if (backend === 'table' && !artifacts.tableUi) {
    throw new Error(
      'This project declares "backend": "table" and has no index.html, so a player has no table '
      + 'surface to load. A table mounts GameShell from index.html; add one, or declare '
      + '"backend": "world".',
    );
  }

  const playerCount = seatRange(rules);

  const {
    agents: _agents, platforms: _platforms, publisher: _publisher, gameOptions, playerOptions, firstTurnTip: _firstTurnTip, ...rest
  } = config;
  const publishedPlayerOptions = mergePlayerOptions(rules.backend === 'realtime' ? undefined : rules.definition.playerOptions, playerOptions);

  return {
    ...rest,
    ...coverArtPaths(config),
    ...(resolvedTip.tip === undefined ? {} : { firstTurnTip: resolvedTip.tip }),
    ...(gameOptions === undefined ? {} : { gameOptions: publishedGameOptions(gameOptions) }),
    ...(Object.keys(publishedPlayerOptions).length === 0
      ? {}
      : { playerOptions: Object.entries(publishedPlayerOptions).map(([id, option]) => ({ id, ...option })) }),
    backend,
    capabilities: resolveCapabilities({ ...rules, declared: config }),
    ...(rules.backend === 'world' ? { world: deriveWorldBlock(rules.definition.world!) } : {}),
    buildTime: new Date().toISOString(),
    version,
    engineRevision,
    // After the config spread, so only the building BoardSmith sets it; separate numbers so a real-time-only wire change never bumps table and world (#1999).
    ...(rules.backend === 'realtime'
      ? { realtimeProtocol: REALTIME_PROTOCOL_VERSION }
      // buildServerBundle refuses rules that keep module-level state, so a host may run this rules.js once for many tables (#2016).
      : { platformProtocol: PLATFORM_PROTOCOL_VERSION, moduleState: 'none' }),
    // Last, after the config spread, so the derived seat range overwrites any stale hand-edited one; absent for a world-only bundle.
    ...(playerCount === undefined ? {} : { playerCount }),
  };
}

type BuiltSurfaces = {
  // What the output folder holds besides manifest.json, for the summary.
  readonly layout: readonly string[];
} & ({ readonly rules: ManifestRules; readonly artifacts: { tableUi: boolean; worldUi: boolean } } | { readonly manifest: Record<string, unknown> });

// A boardsmith/next game's rules, which the host runs, and its table page, built around its board.
async function buildNextRules(
  project: { cwd: string; outDir: string; config: Record<string, unknown>; context: 'monorepo' | 'standalone'; rulesPath: string; game: GameRules<unknown> },
  spinner: Ora,
): Promise<BuiltSurfaces> {
  const { cwd, outDir, context, rulesPath } = project;
  const manifest = deriveNextManifest(project.config, project.game);
  spinner.start('Building game rules...');
  const bundle = await withCommandBuildDir(cwd, 'build', (tempDir) => buildNextBundle({ rulesPath, tempDir, context, members: RULES_WIRE_MEMBERS }));
  mkdirSync(join(outDir, 'rules'), { recursive: true });
  writeFileSync(join(outDir, 'rules', 'rules.js'), bundle);
  spinner.succeed('Game rules built');
  spinner.start('Building the page...');
  const file = nextPageFile(project.game);
  const page = await nextPageConfig(cwd, rulesPath, project.game);
  await viteBuild({
    ...page,
    base: './',
    build: {
      ...floorBuildOptions,
      outDir: join(outDir, 'ui'),
      copyPublicDir: false,
      emptyOutDir: true,
      rollupOptions: { input: [...nextPages(cwd, project.game).keys()] },
    },
    esbuild: floorEsbuildOptions,
    plugins: [...page.plugins!, browserFloorCheck()],
    logLevel: 'warn',
  });
  spinner.succeed('Page built');
  const tutorial = project.game.tutorial === undefined ? [] : [`  ${NEXT_TUTORIAL} - the tutorial, played in the browser with no server`];
  return { manifest, layout: ['rules/  - Game rules bundle', `ui/     - The page, ${file}${existsSync(join(cwd, NEXT_BOARD)) ? `, with ${NEXT_BOARD}` : ''}`, ...tutorial] };
}

async function buildTableSurfaces(
  project: {
    cwd: string;
    outDir: string;
    config: Record<string, unknown>;
    context: 'monorepo' | 'standalone';
    rulesPath: string;
    backend: 'table' | 'world';
  },
  spinner: Ora,
): Promise<BuiltSurfaces> {
  const { cwd, outDir, config, context, rulesPath, backend } = project;
  spinner.start('Building game rules...');
  const serverBundle = await withCommandBuildDir(cwd, 'build', (tempDir) =>
    buildServerBundle({ rulesPath, tempDir, context, backend, gameOptions: config.gameOptions }),
  );
  mkdirSync(join(outDir, 'rules'), { recursive: true });
  writeFileSync(join(outDir, 'rules', 'rules.js'), serverBundle);
  spinner.succeed('Game rules built');

  const worldEntry = join(cwd, WORLD_ENTRY_HTML);
  const tableUi = tableUiState(cwd).state === 'present';
  await writeWorldEntryIfMissing(cwd, config);
  const hasWorldUi = existsSync(worldEntry);
  const ui = resolveUiBuild(cwd, tableUi, hasWorldUi);
  spinner.start(`Building UI${ui.surfaces === '' ? '' : ` (${ui.surfaces})`}...`);
  await viteBuild({
    root: cwd,
    base: './',
    build: {
      ...floorBuildOptions,
      outDir: join(outDir, 'ui'),
      copyPublicDir: false,
      emptyOutDir: true,
      ...(ui.input === undefined ? {} : { rollupOptions: { input: ui.input } }),
    },
    esbuild: floorEsbuildOptions,
    plugins: [browserFloorCheck()],
    logLevel: 'warn',
  });
  spinner.succeed(`UI built${ui.surfaces === '' ? '' : ` (${ui.surfaces})`}`);

  // `.boardsmith` is shared with pack, scratch, chunk worktrees and other runs, so only this run's own build dir is created and deleted (#543).
  const definition = await withCommandBuildDir(cwd, 'build', (tempDir) =>
    loadGameDefinition(rulesPath, tempDir, context, config.gameOptions),
  );
  const browserLayout = tableUi
    ? await writeBrowserSurfaces({ cwd, outDir, rulesPath, context, backend, config, definition })
    : [];
  return {
    rules: { backend, definition },
    artifacts: { tableUi, worldUi: hasWorldUi },
    layout: [
      'rules/  - Game logic bundle',
      'ui/     - User interface bundle',
      ...(hasWorldUi && tableUi ? ['  index.html - the table surface (GameShell)'] : []),
      ...(hasWorldUi ? ['  world.html - the resident-world surface (WorldShell)'] : []),
      ...browserLayout,
    ],
  };
}

// Written beside the table page they frame; each is omitted when the game cannot play that surface.
async function writeBrowserSurfaces(
  args: Omit<Parameters<typeof buildTutorialSurface>[0], 'tempDir' | 'gameTheme'> & { cwd: string; outDir: string },
): Promise<string[]> {
  const gameTheme = await inlinedGameTheme(args.cwd);
  const writeFiles = (files: Record<string, string> | undefined): boolean => {
    for (const [file, text] of Object.entries(files ?? {})) writeFileSync(join(args.outDir, 'ui', file), text);
    return files !== undefined;
  };
  const tutorial = writeFiles(await withCommandBuildDir(args.cwd, 'build', (tempDir) => buildTutorialSurface({ ...args, tempDir, gameTheme })));
  const solo = writeFiles(await withCommandBuildDir(args.cwd, 'build', (tempDir) => buildSoloSurface({ ...args, tempDir, gameTheme })));
  return [
    ...(tutorial ? ['  tutorial.html - the tutorial, played in the browser with no server'] : []),
    ...(solo ? ['  solo.html - solo play, run in the browser with no server'] : []),
  ];
}

// A real-time game runs only in its players' browsers, so its page bundles the simulation and there are no server rules to build.
async function buildRealtimeSurfaces(cwd: string, outDir: string, config: Record<string, unknown>, spinner: Ora): Promise<BuiltSurfaces> {
  // Loaded first so a game that fails to load leaves the output folder empty rather than unrecognisable as a build.
  const definition = await loadRealtimeGame(cwd, config, 'build');
  spinner.start('Building the real-time page...');
  await viteBuild({
    root: dirname(realtimePagePath(cwd, config)),
    base: './',
    build: {
      ...floorBuildOptions,
      outDir: join(outDir, 'ui'),
      copyPublicDir: false,
      emptyOutDir: true,
    },
    esbuild: floorEsbuildOptions,
    plugins: [browserFloorCheck()],
    logLevel: 'warn',
  });
  spinner.succeed('Real-time page built');
  return {
    rules: { backend: 'realtime', definition },
    artifacts: { tableUi: false, worldUi: false },
    layout: ['ui/     - The game page, with the game\'s simulation bundled in'],
  };
}

async function buildLibrary(repoRoot: string): Promise<void> {
  console.log(styleText('cyan', '\nBuilding BoardSmith CLI...\n'));
  const spinner = ora(`Bundling ${CLI_ENTRY}...`).start();

  try {
    await buildCli(repoRoot);
  } catch (error) {
    spinner.fail('CLI build failed');
    // Thrown, not printed: cli.ts renders one clean line, where printing the error showed its stack and internal paths (#240).
    throw new Error(
      `Building the BoardSmith CLI failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  spinner.succeed(`CLI built (${CLI_OUTFILE})`);
  console.log(styleText('dim', '\n  Installed copies of BoardSmith run this bundle.'));
  console.log(styleText('dim', '  Inside this repo the CLI always runs from source, so you rarely need it.\n'));
}

async function writeWorldEntryIfMissing(
  cwd: string,
  config: Record<string, unknown>,
): Promise<void> {
  if (config.backend !== 'world') return;
  const { created } = await ensureWorldEntry(cwd, String(config.displayName || config.name));
  for (const file of created) {
    console.log(
      styleText('dim', `  Wrote ${file} - a world project needs an entry, and this one had none.`),
    );
  }
}

export function resolveUiBuild(
  cwd: string,
  tableUi: boolean,
  hasWorldUi: boolean,
): { surfaces: string; input?: Record<string, string> } {
  if (tableUi && !hasWorldUi) return { surfaces: '' };
  return {
    surfaces: tableUi ? 'table and world' : 'world',
    input: {
      ...(tableUi ? { index: join(cwd, 'index.html') } : {}),
      ...(hasWorldUi ? { world: join(cwd, WORLD_ENTRY_HTML) } : {}),
    },
  };
}

const DEFAULT_OUT_DIR = 'dist';

export function buildOutputDir(cwd: string, outDir: string | undefined): string {
  return resolveUserPath(cwd, outDir ?? DEFAULT_OUT_DIR);
}

// A table or world build writes its rules first, so even one that stopped part way is recognisable; a real-time build has none.
function looksLikeBuildOutput(dir: string): boolean {
  if (existsSync(join(dir, 'rules', 'rules.js'))) return true;
  try {
    return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8')).backend === 'realtime';
  } catch {
    return false;
  }
}

// Native realpath: on macOS the plain one keeps the typed letter case, so /USERS/me would not match /Users/me.
export function outDirRefusal(projectDir: string, outDir: string): string | undefined {
  if (!existsSync(outDir)) return undefined;
  if (lstatSync(outDir).isSymbolicLink()) {
    return 'it is a symlink, and emptying it would remove only the link and send the build somewhere new.';
  }
  const real = realpathSync.native(outDir);
  if (isSameOrInside(real, realpathSync.native(projectDir))) return 'it is the project folder or a folder holding it.';
  if (real === realpathSync.native(homedir())) return 'it is your home folder.';
  if (!statSync(real).isDirectory()) return 'it is a file, not a folder.';
  if (readdirSync(real).length > 0 && !looksLikeBuildOutput(real)) {
    return 'it is not empty and holds neither rules/rules.js nor a real-time manifest.json, so it does not look like an earlier build output.';
  }
  return undefined;
}

function emptyBuildOutputDir(projectDir: string, outDir: string): void {
  const refusal = outDirRefusal(projectDir, outDir);
  if (refusal !== undefined) {
    throw new Error(
      `Refusing to empty the build output folder ${outDir}: ${refusal} ` +
      `Build deletes everything in its output folder first, so pass --out-dir a folder used only for build output, such as ${join(projectDir, 'dist')}.`,
    );
  }
  if (existsSync(outDir)) rmSync(outDir, { recursive: true });
}

// Rules that fail to load fail as any build of them does, named as a build failure.
async function findNextGame(cwd: string, rulesPath: string, context: 'monorepo' | 'standalone'): Promise<GameRules<unknown> | undefined> {
  try {
    return await withCommandBuildDir(cwd, 'build', (tempDir) => loadNextGame(rulesPath, tempDir, context));
  } catch (error) {
    throw new Error(`Building this game failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function buildCommand(options: BuildOptions): Promise<void> {
  await buildProject(process.cwd(), options);
}

// Restores process.env because Vite sets NODE_ENV and copies .env keys into it and never puts them back (#532).
export async function buildProject(projectDir: string, options: BuildOptions): Promise<void> {
  const envBefore = { ...process.env };
  try {
    await buildProjectIn(projectDir, options);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in envBefore)) delete process.env[key];
    }
    Object.assign(process.env, envBefore);
  }
}

async function buildProjectIn(projectDir: string, options: BuildOptions): Promise<void> {
  // Vite names HTML entries relative to the root, and a root reached through a symlink (macOS /var) puts the entry outside it.
  const cwd = realpathSync(projectDir);
  const outDir = buildOutputDir(cwd, options.outDir);

  const context = getProjectContext(cwd);
  if (context === 'monorepo') {
    await buildLibrary(cwd);
    return;
  }

  const { config, pkg } = requireGameProjectManifests(cwd);
  const backend = readBackend(config);
  const rulesPath = resolveRulesDir(cwd, config);
  requireRulesIndex(rulesPath);
  const game = backend === 'realtime' ? undefined : await findNextGame(cwd, rulesPath, context);
  if (game === undefined) {
    resolveGameVersion(config, pkg);
    requireProjectUi(cwd, config);
  }
  const strayPage = game === undefined ? undefined : strayPageProblem(cwd, game);
  if (strayPage !== undefined) throw new Error(strayPage);
  // Walked for its refusal: public/ is copied into the bundle as is, and publish cannot follow a linked folder there (#1114).
  listFiles(join(cwd, 'public'), { sourceTree: false });
  emptyBuildOutputDir(cwd, outDir);

  console.log(styleText('cyan', `\nBuilding ${game?.name ?? (config.displayName || config.name)}...\n`));

  const spinner = ora();

  try {
    const built = backend === 'realtime'
      ? await buildRealtimeSurfaces(cwd, outDir, config, spinner)
      : game !== undefined
        ? await buildNextRules({ cwd, outDir, config, context, rulesPath, game }, spinner)
        : await buildTableSurfaces({ cwd, outDir, config, context, rulesPath, backend }, spinner);

    const publicDir = join(cwd, 'public');
    if (existsSync(publicDir)) {
      cpSync(publicDir, outDir, { recursive: true });
    }

    spinner.start('Generating manifest...');
    const manifest = 'manifest' in built ? built.manifest : deriveManifest(config, pkg, built.rules, ENGINE_REVISION, built.artifacts);

    for (const [key, path] of Object.entries(coverArtPaths(config))) {
      if (!existsSync(join(cwd, path)) || !statSync(join(cwd, path)).isFile()) {
        throw new Error(`boardsmith.json "${key}" names ${path}, which is not a file. Add the file at ${join(cwd, path)}, or remove the "${key}" key.`);
      }
      cpSync(join(cwd, path), join(outDir, path));
    }

    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      join(outDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2)
    );
    spinner.succeed('Manifest generated');

    console.log(styleText('green', '\nBuild complete!\n'));
    console.log(styleText('dim', `  Output: ${outDir}/`));
    for (const line of built.layout) console.log(styleText('dim', `    ${line}`));
    console.log(styleText('dim', `    manifest.json - Game metadata\n`));

    console.log(styleText('cyan', 'Next steps:'));
    console.log(styleText('dim', '  boardsmith validate  - Run pre-publish checks'));
    console.log(styleText('dim', '  boardsmith publish   - Publish to boardsmith.io\n'));

  } catch (error) {
    spinner.fail('Build failed');
    throw new Error(
      `Building this game failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
