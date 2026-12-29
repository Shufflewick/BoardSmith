import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, posix, resolve, dirname, extname, sep } from 'node:path';
import { toPosix } from '../lib/posix-path.js';
import { build, type Plugin as EsbuildPlugin } from 'esbuild';
import { pathToFileURL, fileURLToPath } from 'node:url';

import type { GameRules } from '../../stepped/index.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';
import { requireRulesIndex, resolveRulesDir } from '../lib/game-project.js';
import { PACKAGE_NAME } from '../lib/project-paths.js';
import { readIfExistsSync } from '../lib/read-if-exists.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { getProjectContext } from '../lib/project-context.js';
import { moduleStateViolations } from '../lib/module-state.js';
import { RulesError } from '../dev-host/rules-worker.js';

// Three levels up reaches the repo root from src/ or dist/, so this file must stay in src/cli/commands/.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const cliMonorepoRoot = resolve(__dirname, '..', '..', '..');

// Derived from package.json exports, not a hand map: a hand copy drifted and left projects unable to resolve a subpath.
let sourceEntries: ReadonlyMap<string, string> | null = null;

export function boardsmithSourceEntries(): ReadonlyMap<string, string> {
  if (sourceEntries !== null) return sourceEntries;

  const manifestPath = join(cliMonorepoRoot, 'package.json');
  let manifest: { exports?: Record<string, unknown> };
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { exports?: Record<string, unknown> };
  } catch (error) {
    throw new Error(
      `Could not read ${manifestPath}, so '${PACKAGE_NAME}/...' imports cannot be resolved from ` +
        `source. This is the BoardSmith checkout's own manifest and it is where every ` +
        `entrypoint is declared: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const declared = Object.entries(manifest.exports ?? {});
  if (declared.length === 0) {
    throw new Error(
      `${manifestPath} declares no "exports", so nothing says what '${PACKAGE_NAME}/...' means. ` +
        'Every entrypoint a game may import is declared there.',
    );
  }

  const entries = new Map<string, string>();
  for (const [subpath, target] of declared) {
    const file =
      typeof target === 'string'
        ? target
        : ((target as { import?: string; types?: string } | null)?.import ??
          (target as { types?: string } | null)?.types);
    if (typeof file !== 'string') continue;
    entries.set(
      posix.join(PACKAGE_NAME, subpath),
      resolve(cliMonorepoRoot, file),
    );
  }

  sourceEntries = entries;
  return entries;
}

function boardsmithResolvePlugin(context: 'monorepo' | 'standalone'): EsbuildPlugin {
  if (context === 'standalone') {
    return {
      name: 'boardsmith-resolve-noop',
      setup() {
        // No-op: let normal resolution handle BoardSmith imports
      },
    };
  }

  return {
    name: 'boardsmith-resolve',
    setup(esbuildBuild) {
      esbuildBuild.onResolve({ filter: new RegExp(`^${PACKAGE_NAME}(/.*)?$`) }, (args) => {
        // An unexported specifier is left to esbuild, which refuses it by name; inventing a path would turn a typo into a missing file.
        const file = boardsmithSourceEntries().get(args.path);
        return file === undefined ? undefined : { path: file };
      });
    },
  };
}

const rawImportPlugin: EsbuildPlugin = {
  name: 'boardsmith-raw',
  setup(esbuildBuild) {
    esbuildBuild.onResolve({ filter: /\?raw$/ }, async (args) => {
      const found = await esbuildBuild.resolve(args.path.slice(0, -'?raw'.length), {
        kind: args.kind,
        importer: args.importer,
        resolveDir: args.resolveDir,
      });
      return found.errors.length > 0 ? { errors: found.errors } : { path: found.path, namespace: 'boardsmith-raw' };
    });
    esbuildBuild.onLoad({ filter: /.*/, namespace: 'boardsmith-raw' }, (args) => ({
      contents: readFileSync(args.path),
      loader: 'text',
    }));
  },
};

// The game's page imports this same export, so what dev, build and validate check is what players run.
export async function loadRealtimeGame(
  cwd: string,
  config: { paths?: { rules?: string } },
  command: 'build' | 'validate',
): Promise<RealtimeGame<unknown, InputValue>> {
  return withCommandBuildDir(cwd, command, (tempDir) => realtimeGameIn(cwd, config, tempDir));
}

// For a caller that owns tempDir's removal, as dev does through its holdings.
export async function realtimeGameIn(cwd: string, config: { paths?: { rules?: string } }, tempDir: string): Promise<RealtimeGame<unknown, InputValue>> {
  const rulesPath = resolveRulesDir(cwd, config);
  requireRulesIndex(rulesPath);
  return importRealtimeGame(rulesPath, tempDir, getProjectContext(cwd));
}

async function importRealtimeGame(rulesPath: string, tempDir: string, context: 'monorepo' | 'standalone'): Promise<RealtimeGame<unknown, InputValue>> {
  const bundlePath = await buildRuntimeBundle({ rulesPath, tempDir, name: 'realtime', context, exports: ['export const realtimeGame = rules.realtimeGame;'] });
  const { realtimeGame } = await importBundle(bundlePath);
  const game = realtimeGame as Partial<RealtimeGame<unknown, InputValue>> | undefined;
  if (typeof game !== 'object' || game === null || typeof game.setup !== 'function' || typeof game.step !== 'function' || typeof game.outcome !== 'function') {
    throw new Error(
      `boardsmith.json declares "backend": "realtime", so ${join(rulesPath, 'index.ts')} must export the game as realtimeGame: ` +
        '`export const realtimeGame = { seats: { min, max }, setup, step, outcome }`, the same export the game\'s page imports.',
    );
  }
  return game as RealtimeGame<unknown, InputValue>;
}

const packageSrc = extname(__filename) === '.ts' ? resolve(__dirname, '..', '..') : resolve(__dirname, '..', 'src');

export function packageSourceFile(pathUnderSrc: string): string {
  const file = join(packageSrc, pathUnderSrc);
  if (!existsSync(file)) {
    throw new Error(
      `this BoardSmith install is missing its own source file src/${pathUnderSrc}. ` +
        'Reinstall BoardSmith so the package is whole',
    );
  }
  return file;
}

export function cliSourceFile(pathUnderCli: string): string {
  return packageSourceFile(join('cli', pathUnderCli));
}

interface EngineCopy {
  name: string;
  dir: string;
}

// Known by the command it provides, since a copy made before the rename has another package name (#2231).
function engineCopyHolding(file: string): EngineCopy | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const raw = readIfExistsSync(join(dir, 'package.json'), (path) => readFileSync(path, 'utf-8'));
    if (raw !== undefined) {
      const { name, bin } = JSON.parse(raw) as { name: string; bin?: { boardsmith?: string } };
      // The case on disk, so a link or a command typed in other case on macOS is still the same install.
      return bin?.boardsmith === undefined ? undefined : { name, dir: realpathSync.native(dir) };
    }
    if (dirname(dir) === dir) return undefined;
  }
}

// Each install brings its own engine, and a bundle must hold exactly one (#696).
function requireOneBoardsmith(inputs: readonly string[]): void {
  const cliAsBundled = realpathSync(resolve(dirname(cliSourceFile('cli.ts')), '..', '..'));
  const fromCli = (input: string): boolean => input.startsWith(cliAsBundled + sep);
  if (!inputs.some(fromCli)) return;
  const cli = realpathSync.native(cliAsBundled);
  const other = inputs.filter((input) => !fromCli(input)).map(engineCopyHolding).find((copy) => copy !== undefined && copy.dir !== cli);
  if (other === undefined) return;
  const why =
    `This game's rules import ${other.name} from ${other.dir}, but this boardsmith command runs from ${cli}. ` +
    'The command builds its own code into the rules bundle, so the bundle would hold two copies of the engine. ';
  throw new Error(
    other.name === PACKAGE_NAME
      ? `${why}Run the game's own boardsmith from the game's directory ` +
          `(npx boardsmith ...), or install this boardsmith into the game (npm install ${cli}).`
      : `${why}The package is now called ${PACKAGE_NAME}: install it in the game (npm install ${cli}) ` +
          `and change the game's imports as ${join(cli, 'docs', 'migration-guide.md')} says.`,
  );
}

// What a published game runs in the browser or on the platform: one file, minified, requiring nothing.
async function bundleForRelease(args: {
  name: string;
  entry: string[];
  tempDir: string;
  context: 'monorepo' | 'standalone';
  format: 'cjs' | 'iife';
  rulesPath?: string;
}): Promise<{ code: string; inputs: string[] }> {
  const entryPath = join(args.tempDir, `${args.name}-entry.ts`);
  writeFileSync(entryPath, [...args.entry, ''].join('\n'));
  const workingDir = realpathSync(args.tempDir);
  const { outputFiles, metafile } = await build({
    absWorkingDir: workingDir,
    entryPoints: [entryPath],
    metafile: true,
    write: false,
    bundle: true,
    format: args.format,
    platform: 'browser',
    minify: true,
    // A published game always runs in production mode, whatever the host's environment says.
    define: {
      'import.meta.env': JSON.stringify({ MODE: 'production', DEV: false, PROD: true }),
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    logLevel: 'silent',
    plugins: [boardsmithResolvePlugin(args.context), rawImportPlugin],
  });
  const inputs = Object.keys(metafile.inputs).map((input) => resolve(workingDir, input));
  if (args.context === 'standalone' && args.rulesPath !== undefined) requireOneBoardsmith(inputs);
  return { code: outputFiles[0]!.text, inputs };
}

// A host may run a passing bundle once for many tables, which the manifest's moduleState: 'none' tells it, so every file in it is checked, engine included (#2016).
function requireNoModuleState(inputs: readonly string[]): void {
  const found = moduleStateViolations(inputs, process.cwd(), packageSrc);
  if (found.length === 0) return;
  throw new Error(
    `The rules bundle keeps state at module level, which a game's rules may not do:\n`
      + found.map((v) => `  ${v.file}:${v.line}:${v.column} - ${v.message}`).join('\n'),
  );
}

// A rules bundle for a game written with @boardsmith/engine/stepped: the wire's members over JSON, from the game's `game` export, requiring nothing (#2052).
export async function buildSteppedBundle(args: { rulesPath: string; tempDir: string; context: 'monorepo' | 'standalone'; members: readonly string[] }): Promise<string> {
  const glue = JSON.stringify(toPosix(packageSourceFile('stepped/wire.ts')));
  const { code, inputs } = await bundleForRelease({
    ...args,
    name: 'stepped',
    entry: [
      `import { game } from ${JSON.stringify(toPosix(join(args.rulesPath, 'index.ts')))};`,
      `import { rulesWire } from ${glue};`,
      `export const { ${args.members.join(', ')} } = rulesWire(game);`,
    ],
    format: 'cjs',
  });
  // A host loads it once and plays every table of the game with it, so nothing may carry from one table to the next.
  requireNoModuleState(inputs);
  return code;
}

// The rules' `game` export: a table game or a world written with @boardsmith/engine/stepped.
export async function loadSteppedGame(rulesPath: string, tempDir: string, context: 'monorepo' | 'standalone'): Promise<GameRules<unknown>> {
  const bundlePath = await buildRuntimeBundle({ rulesPath, tempDir, name: 'stepped-game', context, exports: ['export const game = rules.game;'] });
  const { game } = await importRules(bundlePath);
  if (!declaredWithStepped(game)) {
    throw new Error(
      `${join(rulesPath, 'index.ts')} must export the game as game, declared with @boardsmith/engine/stepped: ` +
        '`export const game = rulesFor(schema).game({ ... })`, or `worldRulesFor(schema).world({ ... })` for a world.',
    );
  }
  return game;
}

// An error thrown while the bundle loads is one the rules threw, so it keeps the stack that names their line.
async function importRules(bundlePath: string): Promise<Record<string, unknown>> {
  try {
    return await importBundle(bundlePath);
  } catch (error) {
    throw error instanceof Error ? new RulesError(error.message, error.stack ?? error.message) : error;
  }
}

function declaredWithStepped(game: unknown): game is GameRules<unknown> {
  const declared = game as Partial<GameRules<unknown>> | null;
  return typeof declared === 'object' && declared !== null && declared.schema?.kind === 'schema' && typeof declared.setup === 'function' && typeof declared.moves === 'object';
}

interface RuntimeBundleArgs {
  rulesPath: string;
  tempDir: string;
  name: string;
  context: 'monorepo' | 'standalone';
  exports: readonly string[];
}

export async function buildRuntimeBundle(args: RuntimeBundleArgs): Promise<string> {
  const rulesIndexPath = join(args.rulesPath, 'index.ts');
  const entryPath = join(args.tempDir, `${args.name}-entry.ts`);
  writeFileSync(
    entryPath,
    [
      `import * as rules from ${JSON.stringify(toPosix(rulesIndexPath))};`,
      ...args.exports,
    ].join('\n'),
  );
  // The real path, so Node resolves the map's relative sources from where esbuild wrote them (macOS links /tmp and /var).
  const workingDir = realpathSync(args.tempDir);
  const bundlePath = join(workingDir, `${args.name}-bundle.mjs`);

  const { metafile } = await build({
    // The metafile's inputs are relative to this; esbuild's default is the cwd its service started in (#1732).
    absWorkingDir: workingDir,
    entryPoints: [entryPath],
    metafile: true,
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: bundlePath,
    sourcemap: 'inline',
    sourcesContent: false,
    logLevel: 'silent',
    plugins: [boardsmithResolvePlugin(args.context), rawImportPlugin],
  });
  if (args.context === 'standalone') {
    requireOneBoardsmith(Object.keys(metafile.inputs).map((input) => resolve(workingDir, input)));
  }
  return bundlePath;
}

async function importBundle(bundlePath: string): Promise<Record<string, unknown>> {
  process.setSourceMapsEnabled(true);
  // Cache-busted with load, not t: Vite strips a t= query as its HMR timestamp, so a rules reload re-ran the old rules.
  return (await import(`${pathToFileURL(bundlePath).href}?load=${Date.now()}`)) as Record<string, unknown>;
}
