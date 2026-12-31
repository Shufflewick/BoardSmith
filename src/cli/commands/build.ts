import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { build as viteBuild } from 'vite';
import { styleText } from 'node:util';
import ora, { type Ora } from 'ora';
import { ENGINE_REVISION, RULES_WIRE_MEMBERS, RULES_WIRE_VERSION } from '../../contract/index.js';
import { buildSteppedBundle, loadSteppedGame, loadRealtimeGame } from './game-runtime.js';
import { getProjectContext } from '../lib/project-context.js';
import { buildCli, CLI_ENTRY, CLI_OUTFILE } from '../lib/build-cli.js';
import { resolveUserPath } from '../lib/user-path.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { posixRelative } from '../lib/posix-path.js';
import { requireGameProjectManifests, requireRulesIndex, requireProjectUi, resolveRulesDir, UI_ENTRY, UI_FILE, type GameProjectConfig } from '../lib/game-project.js';
import { realtimePageConfig, realtimePages, refuseStrayPage, STEPPED_SOLO, STEPPED_TUTORIAL, steppedPageConfig, steppedPageFile, steppedPageFiles, steppedPages, type PageConfig } from '../lib/stepped-page.js';
import { listFiles } from '../lib/source-files.js';
import { coverArtPaths } from '../lib/cover-art.js';
import { GAME_BACKENDS, paletteBackendProblem, unknownKeyMessages } from '../lib/config-schema.js';
import { browserFloorCheck, floorBuildOptions } from '../lib/browser-floor.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { GameRules, SteppedManifest } from '../../stepped/index.js';
import type { Seating } from '../../stepped/manifest.js';
import { firstTurnTipProblem, parseColorPalette } from '../../stepped/manifest.js';
import { PAGE_FORMAT } from '../../ui/host/format.js';
import { REALTIME_PROTOCOL_VERSION, type InputValue } from '../../realtime/protocol.js';
import { realtimeCapabilities, realtimeCapabilityProblems } from '../lib/realtime-capabilities.js';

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

type GameBackend = (typeof GAME_BACKENDS)[number];

// No default: a default backend is one nobody chose, and each holds state in its own way.
export function readBackend(config: Record<string, unknown>): GameBackend {
  const declared = config.backend;
  if ((GAME_BACKENDS as readonly unknown[]).includes(declared)) return declared as GameBackend;
  const named = GAME_BACKENDS.map((backend) => `"${backend}"`).join(' or ');
  throw new Error(
    `boardsmith.json must declare a "backend": ${named}. `
    + '"table" is a game declared with `rulesFor(schema).game`, "world" one declared with `worldRulesFor(schema).world`, '
    + 'and "realtime" runs in every player\'s browser in step with a relay, many steps a second, with no server rules. '
    + (declared === undefined
      ? 'It has no default: what a game may promise its players follows from it.'
      : `Got ${JSON.stringify(declared)}, which is not a backend this engine runs.`),
  );
}

function checkConfig(config: Record<string, unknown>): void {
  const unknownKeys = unknownKeyMessages(config);
  if (unknownKeys.length > 0) throw new Error(unknownKeys.join('\n\n'));
  const tipProblem = firstTurnTipProblem(config.firstTurnTip, 'boardsmith.json');
  if (tipProblem !== undefined) throw new Error(tipProblem);
  const paletteProblem = paletteBackendProblem(config);
  if (paletteProblem !== undefined) throw new Error(paletteProblem);
}

// What a @boardsmith/engine/stepped game states in its rules, and the field that states it: a second copy in boardsmith.json could disagree.
const STATED_IN_RULES: Readonly<Record<string, string>> = { displayName: 'name' };

// How the platform seats the game, by the backend boardsmith.json declares, which must be the one the rules declare.
function steppedSeating(config: Record<string, unknown>, game: GameRules<unknown>): Seating {
  const backend = game.world === true ? 'world' : 'table';
  if (config.backend !== backend) {
    const declared = backend === 'world' ? 'world with `worldRulesFor(schema).world`' : 'game with `rulesFor(schema).game`';
    const fix = backend === 'world' ? '' : ', or declare the world with `worldRulesFor(schema).world`';
    throw new Error(`boardsmith.json declares "backend": ${JSON.stringify(config.backend)}, but the rules declare a ${declared}. Declare "backend": "${backend}" in boardsmith.json${fix}.`);
  }
  if (backend === 'world') {
    return { backend, world: { maxPlayers: game.players.max } };
  }
  const options = Object.entries(game.options).map(([id, option]) => ({ id, ...option }));
  const seatOptions = Object.entries(game.seatOptions).map(([id, option]) => ({ id, ...option }));
  const { colorPalette } = config;
  return {
    backend,
    playerCount: { min: game.players.min, max: game.players.max },
    ...(options.length === 0 ? {} : { gameOptions: options }),
    ...(seatOptions.length === 0 ? {} : { seatOptions }),
    ...(colorPalette === undefined ? {} : { colorPalette: parseColorPalette(colorPalette, game.players.max, 'boardsmith.json') }),
  };
}

function refuseStatedTwice(config: Record<string, unknown>): void {
  for (const [key, field] of Object.entries(STATED_IN_RULES)) {
    if (Object.hasOwn(config, key)) throw new Error(`boardsmith.json declares "${key}", which this game states in its rules as \`${field}\`. Delete it from boardsmith.json.`);
  }
}

// Everything the definition states comes from it, so the author writes each once (#2052); no version, which the platform assigns (#2071).
export function deriveSteppedManifest(config: Record<string, unknown>, game: GameRules<unknown>): SteppedManifest & Record<string, unknown> {
  checkConfig(config);
  const seating = steppedSeating(config, game);
  refuseStatedTwice(config);
  const { agents: _agents, platforms: _platforms, publisher: _publisher, firstTurnTip, ...rest } = config;
  const owned: SteppedManifest = {
    displayName: game.name,
    ...seating,
    ...(typeof firstTurnTip === 'string' ? { firstTurnTip: firstTurnTip.trim() } : {}),
    ...(game.bot === undefined ? {} : { bot: true }),
    ...(game.carry === undefined ? {} : { carry: true }),
    engineRevision: ENGINE_REVISION,
    rulesWire: RULES_WIRE_VERSION,
    pageFormat: PAGE_FORMAT,
  };
  return { ...rest, ...coverArtPaths(config), buildTime: new Date().toISOString(), ...owned };
}

// From the compiled rules and the building engine; the seat range comes from code, so a hand-edited one cannot disagree.
export function deriveRealtimeManifest(
  config: Record<string, unknown>,
  pkg: Record<string, unknown>,
  game: Pick<RealtimeGame<unknown, InputValue>, 'seats' | 'botInput'>,
): Record<string, unknown> {
  const problems = realtimeCapabilityProblems(game);
  if (problems.length > 0) throw new Error(problems.join('\n\n'));
  const version = resolveGameVersion(config, pkg);
  checkConfig(config);
  const { agents: _agents, platforms: _platforms, publisher: _publisher, firstTurnTip, ...rest } = config;
  return {
    ...rest,
    ...coverArtPaths(config),
    ...(typeof firstTurnTip === 'string' ? { firstTurnTip: firstTurnTip.trim() } : {}),
    backend: 'realtime',
    capabilities: realtimeCapabilities(game),
    buildTime: new Date().toISOString(),
    version,
    engineRevision: ENGINE_REVISION,
    // After the config spread, so only the building BoardSmith sets them.
    realtimeProtocol: REALTIME_PROTOCOL_VERSION,
    pageFormat: PAGE_FORMAT,
    playerCount: { min: game.seats.min, max: game.seats.max },
  };
}

// What the output folder holds besides boardsmith.json, for the summary.
type Layout = readonly string[];

// The manifest first, so a build that stopped part way is recognised as one; the page is built last, so publish takes none for a whole one.
function beginOutput(cwd: string, outDir: string, config: Record<string, unknown>, manifest: Record<string, unknown>): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'boardsmith.json'), JSON.stringify(manifest, null, 2));
  const publicDir = join(cwd, 'public');
  if (existsSync(publicDir)) cpSync(publicDir, outDir, { recursive: true });
  for (const [key, path] of Object.entries(coverArtPaths(config))) {
    if (!existsSync(join(cwd, path)) || !statSync(join(cwd, path)).isFile()) {
      throw new Error(`boardsmith.json "${key}" names ${path}, which is not a file. Add the file at ${join(cwd, path)}, or remove the "${key}" key.`);
    }
    cpSync(join(cwd, path), join(outDir, path));
  }
}

async function buildPages(outDir: string, page: PageConfig, pages: ReadonlyMap<string, string>): Promise<void> {
  await viteBuild({
    ...page,
    base: './',
    build: {
      ...floorBuildOptions,
      outDir,
      copyPublicDir: false,
      emptyOutDir: false,
      rolldownOptions: { input: [...pages.keys()] },
    },
    plugins: [...page.plugins, browserFloorCheck()],
    logLevel: 'warn',
  });
}

// A @boardsmith/engine/stepped game's rules, which the host runs, and its table page, built around its board.
async function buildSteppedRules(
  project: { cwd: string; outDir: string; config: Record<string, unknown>; context: 'monorepo' | 'standalone'; rulesPath: string; game: GameRules<unknown> },
  spinner: Ora,
): Promise<Layout> {
  const { cwd, outDir, context, rulesPath } = project;
  const manifest = deriveSteppedManifest(project.config, project.game);
  beginOutput(cwd, outDir, project.config, manifest);
  spinner.start('Building game rules...');
  const bundle = await withCommandBuildDir(cwd, 'build', (tempDir) => buildSteppedBundle({ rulesPath, tempDir, context, members: RULES_WIRE_MEMBERS }));
  writeFileSync(join(outDir, 'rules.js'), bundle);
  spinner.succeed('Game rules built');
  spinner.start('Building the page...');
  const file = steppedPageFile(project.game);
  const page = await steppedPageConfig(cwd, rulesPath, project.game, manifest.firstTurnTip);
  await buildPages(outDir, page, steppedPages(cwd, project.game));
  spinner.succeed('Page built');
  const pages = steppedPageFiles(project.game);
  const tutorial = pages.has(STEPPED_TUTORIAL) ? [`${STEPPED_TUTORIAL} - The tutorial, played in the browser with no server`] : [];
  const solo = pages.has(STEPPED_SOLO) ? [`${STEPPED_SOLO} - One player’s game against bots, played in the browser with no server`] : [];
  return ['rules.js - Game rules bundle', `${file} - The page${existsSync(join(cwd, UI_FILE)) ? `, with ${UI_FILE}` : ''}`, ...tutorial, ...solo];
}

// A real-time game runs only in its players' browsers, so its page bundles the simulation and there are no server rules to build.
async function buildRealtimeSurfaces(
  { cwd, outDir, config, pkg, rulesPath }: { cwd: string; outDir: string; config: GameProjectConfig; pkg: Record<string, unknown>; rulesPath: string },
  spinner: Ora,
): Promise<Layout> {
  // Loaded first so a game that fails to load leaves the output folder empty rather than unrecognisable as a build.
  const game = await loadRealtimeGame(cwd, config, 'build');
  beginOutput(cwd, outDir, config, deriveRealtimeManifest(config, pkg, game));
  const displayName = config.displayName || config.name;
  if (!displayName) throw new Error('boardsmith.json gives this game no "displayName", the name players see. Add one.');
  spinner.start('Building the real-time page...');
  await buildPages(outDir, await realtimePageConfig(cwd, rulesPath, displayName), realtimePages(cwd, displayName));
  spinner.succeed('Real-time page built');
  return [`${UI_ENTRY} - The page, with the game's simulation bundled in`];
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

const DEFAULT_OUT_DIR = 'dist';

export function buildOutputDir(cwd: string, outDir: string | undefined): string {
  return resolveUserPath(cwd, outDir ?? DEFAULT_OUT_DIR);
}

// Only a build writes engineRevision, so a project's own boardsmith.json is never taken for one.
function looksLikeBuildOutput(dir: string): boolean {
  try {
    return typeof JSON.parse(readFileSync(join(dir, 'boardsmith.json'), 'utf-8')).engineRevision === 'number';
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
    return 'it is not empty and holds no boardsmith.json that a build wrote, so it does not look like an earlier build output. If an older BoardSmith built it, delete it.';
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
async function findSteppedGame(cwd: string, rulesPath: string, context: 'monorepo' | 'standalone'): Promise<GameRules<unknown>> {
  try {
    return await withCommandBuildDir(cwd, 'build', (tempDir) => loadSteppedGame(rulesPath, tempDir, context));
  } catch (error) {
    throw new Error(`Building this game failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function buildCommand(options: BuildOptions): Promise<void> {
  const cwd = process.cwd();
  await buildProject(cwd, options);
  if (getProjectContext(cwd) === 'monorepo') return;
  console.log(styleText('cyan', 'Next steps:'));
  console.log(styleText('dim', '  npx boardsmith validate                  - Run pre-publish checks'));
  console.log(styleText('dim', '  npx boardsmith publish --prod --preview  - Share a link to try the game\n'));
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

// The files this game's build writes beside those copied from public/, which it would replace.
function builtFiles(game: GameRules<unknown> | undefined): readonly string[] {
  if (game === undefined) return ['boardsmith.json', UI_ENTRY];
  return ['boardsmith.json', 'rules.js', ...steppedPageFiles(game).keys()];
}

function refuseReplaced(cwd: string, publicFiles: readonly string[], built: readonly string[]): void {
  // Lower-cased because a case-insensitive disk opens Rules.js as rules.js.
  const clash = publicFiles.find((file) => built.includes(posixRelative(join(cwd, 'public'), file).toLowerCase()));
  if (clash !== undefined) throw new Error(`${clash} has the name of a file the build writes at the same place. Rename it.`);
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
  const game = backend === 'realtime' ? undefined : await findSteppedGame(cwd, rulesPath, context);
  if (game === undefined) {
    resolveGameVersion(config, pkg);
    requireProjectUi(cwd, config);
  }
  refuseStrayPage(cwd, game);
  // Walked for its refusal: public/ is copied into the bundle as is, and publish cannot follow a linked folder there (#1114).
  refuseReplaced(cwd, listFiles(join(cwd, 'public'), { sourceTree: false }), builtFiles(game));
  emptyBuildOutputDir(cwd, outDir);

  console.log(styleText('cyan', `\nBuilding ${game?.name ?? (config.displayName || config.name)}...\n`));

  const spinner = ora();

  try {
    const layout = game === undefined
      ? await buildRealtimeSurfaces({ cwd, outDir, config, pkg, rulesPath }, spinner)
      : await buildSteppedRules({ cwd, outDir, config, context, rulesPath, game }, spinner);

    console.log(styleText('green', '\nBuild complete!\n'));
    console.log(styleText('dim', `  Output: ${outDir}/`));
    for (const line of layout) console.log(styleText('dim', `    ${line}`));
    console.log(styleText('dim', '    boardsmith.json - Game metadata\n'));
  } catch (error) {
    spinner.fail('Build failed');
    throw new Error(
      `Building this game failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
