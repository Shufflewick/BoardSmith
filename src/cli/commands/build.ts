import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { build as viteBuild } from 'vite';
import { styleText } from 'node:util';
import ora from 'ora';
import { ENGINE_REVISION } from '../../contract/index.js';
import { loadGameDefinition, rulesEntrySource } from './game-runtime.js';
import { getProjectContext } from '../lib/project-context.js';
import { buildCli, CLI_ENTRY, CLI_OUTFILE } from '../lib/build-cli.js';
import { resolveUserPath } from '../lib/user-path.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { requireGameProjectManifests, requireRulesIndex, requireProjectUi, resolveRulesDir, tableUiState } from '../lib/game-project.js';
import { ensureWorldEntry, WORLD_ENTRY_HTML } from '../lib/world-entry.js';
import { listFiles } from '../lib/source-files.js';
import { coverArtPaths } from '../lib/cover-art.js';
import { unknownKeyMessages } from '../lib/config-schema.js';
import { browserFloorCheck, floorBuildOptions, floorEsbuildOptions } from '../lib/browser-floor.js';
import { parseGameOptionList } from '../../session/game-option-selection.js';
import { mergePlayerOptions } from '../lib/player-options.js';
import { readWorldDefinition, type WorldDefinition } from '../../world/index.js';
import type { GameBackend, GameDefinition } from '../../session/index.js';
import {
  GAME_BACKENDS,
  capabilityContradictions,
  isGameBackend,
  resolveCapabilities,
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

// No default: a default backend is one nobody chose, and the two hold state in different ways.
function readBackend(config: Record<string, unknown>): GameBackend {
  const declared = config.backend;
  if (isGameBackend(declared)) return declared;
  const named = GAME_BACKENDS.map((backend) => `"${backend}"`).join(' or ');
  throw new Error(
    `boardsmith.json must declare a "backend": ${named}. `
    + '"table" holds the whole element tree resident, snapshots per action, and keeps history, '
    + 'undo, bots and spectators; "world" keeps only named partitions resident, checkpoints what '
    + 'a command dirtied, and runs continuously. '
    + (declared === undefined
      ? 'It has no default: what a game may promise its players follows from it.'
      : `Got ${JSON.stringify(declared)}, which is not a backend this engine runs.`),
  );
}

// Both numbers come only from the compiled rules: the platform checks the manifest's copy, so a hand-written one could disagree (#194).
function deriveWorldBlock(world: WorldDefinition): {
  maxPlayers: number;
  stateVersion: number;
  migratesFrom?: number;
  fixtures?: string[];
} {
  const declared = readWorldDefinition({ world });
  const fixtureNames = Object.keys(declared.fixtures ?? {});
  return {
    maxPlayers: declared.maxPlayers,
    stateVersion: declared.stateVersion ?? 0,
    ...(declared.migration === undefined ? {} : { migratesFrom: declared.migration.from }),
    ...(fixtureNames.length === 0 ? {} : { fixtures: fixtureNames }),
  };
}

function publishedGameOptions(list: unknown): unknown[] {
  parseGameOptionList(list);
  return (list as Array<{ designerOnly?: true }>).filter((option) => option.designerOnly !== true);
}

export function deriveManifest(
  config: Record<string, unknown>,
  pkg: Record<string, unknown>,
  gameDefinition: Pick<
    GameDefinition,
    'gameClass' | 'minPlayers' | 'maxPlayers' | 'bot' | 'persistence' | 'world' | 'playerOptions'
  >,
  engineRevision: number,
  artifacts: { tableUi: boolean; worldUi: boolean },
): Record<string, unknown> {
  const backend = readBackend(config);

  const contradictions = capabilityContradictions({
    backend,
    definition: gameDefinition,
    declared: config,
  });
  if (contradictions.length > 0) {
    throw new Error(contradictions.join('\n\n'));
  }

  const version = resolveGameVersion(config, pkg);

  const unknownKeys = unknownKeyMessages(config);
  if (unknownKeys.length > 0) throw new Error(unknownKeys.join('\n\n'));
  const timePerTurn = timePerTurnProblem(config.defaultTimePerTurn);
  if (timePerTurn !== undefined) throw new Error(timePerTurn);
  const maxWatch = maxWatchSecondsProblem(config.maxWatchSeconds);
  if (maxWatch !== undefined) throw new Error(maxWatch);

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

  const { minPlayers, maxPlayers } = gameDefinition;
  const hasTableRoster = Number.isInteger(minPlayers) && Number.isInteger(maxPlayers);

  const {
    agents: _agents, platforms: _platforms, publisher: _publisher, gameOptions, playerOptions, ...rest
  } = config;
  const publishedPlayerOptions = mergePlayerOptions(gameDefinition.playerOptions, playerOptions);

  return {
    ...rest,
    ...coverArtPaths(config),
    ...(gameOptions === undefined ? {} : { gameOptions: publishedGameOptions(gameOptions) }),
    ...(Object.keys(publishedPlayerOptions).length === 0
      ? {}
      : { playerOptions: Object.entries(publishedPlayerOptions).map(([id, option]) => ({ id, ...option })) }),
    backend,
    capabilities: resolveCapabilities({
      backend,
      definition: gameDefinition,
      declared: config,
    }),
    ...(backend === 'world' ? { world: deriveWorldBlock(gameDefinition.world!) } : {}),
    buildTime: new Date().toISOString(),
    version,
    engineRevision,
    // Last, after the config spread, so the derived seat range overwrites any stale hand-edited one; absent for a world-only bundle.
    ...(hasTableRoster ? { playerCount: { min: minPlayers, max: maxPlayers } } : {}),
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
  if (readdirSync(real).length > 0 && !existsSync(join(real, 'rules', 'rules.js'))) {
    return 'it is not empty and has no rules/rules.js, so it does not look like an earlier build output.';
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
  resolveGameVersion(config, pkg);
  const rulesPath = resolveRulesDir(cwd, config);
  const rulesIndexPath = requireRulesIndex(rulesPath);
  requireProjectUi(cwd, config);
  // Walked for its refusal: public/ is copied into the bundle as is, and publish cannot follow a linked folder there (#1114).
  listFiles(join(cwd, 'public'), { sourceTree: false });
  emptyBuildOutputDir(cwd, outDir);

  console.log(styleText('cyan', `\nBuilding ${config.displayName || config.name}...\n`));

  const spinner = ora('Building game rules...').start();

  try {
    await withCommandBuildDir(cwd, 'build', async (tempDir) => {
      const rulesEntryPath = join(tempDir, 'rules-entry.ts');
      writeFileSync(rulesEntryPath, rulesEntrySource(rulesIndexPath, parseGameOptionList(config.gameOptions)));
      await viteBuild({
        root: cwd,
        build: {
          outDir: join(outDir, 'rules'),
          copyPublicDir: false,
          lib: {
            entry: rulesEntryPath,
            name: config.name,
            fileName: () => 'rules.js',
            formats: ['cjs'],
          },
          rollupOptions: {
            external: ['boardsmith', /^boardsmith\//],
          },
          emptyOutDir: true,
          // keepNames matters: the engine identifies element types by constructor.name in serialized state and player views.
          minify: 'esbuild',
        },
        esbuild: {
          keepNames: true,
        },
        logLevel: 'warn',
      });
    });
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

    const publicDir = join(cwd, 'public');
    if (existsSync(publicDir)) {
      cpSync(publicDir, outDir, { recursive: true });
    }

    spinner.start('Generating manifest...');

    // `.boardsmith` is shared with pack, scratch, chunk worktrees and other runs, so only this run's own build dir is created and deleted (#543).
    const gameDefinition = await withCommandBuildDir(cwd, 'build', (tempDir) =>
      loadGameDefinition(rulesPath, tempDir, context, config.gameOptions),
    );

    const manifest = deriveManifest(
      config,
      pkg,
      gameDefinition,
      ENGINE_REVISION,
      { tableUi, worldUi: hasWorldUi },
    );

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
    console.log(styleText('dim', `    rules/  - Game logic bundle`));
    console.log(styleText('dim', `    ui/     - User interface bundle`));
    if (hasWorldUi) {
      if (tableUi) {
        console.log(styleText('dim', `      index.html - the table surface (GameShell)`));
      }
      console.log(styleText('dim', `      world.html - the resident-world surface (WorldShell)`));
    }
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
