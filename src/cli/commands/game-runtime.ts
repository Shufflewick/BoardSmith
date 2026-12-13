import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname, extname, sep } from 'node:path';
import { build, type Plugin as EsbuildPlugin } from 'esbuild';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';

import type { GameDefinition } from '../../session/index.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';
import { requireRulesIndex, resolveRulesDir } from '../lib/game-project.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { getProjectContext } from '../lib/project-context.js';
import { DECLARED_GAME_OPTIONS_KEY, parseGameOptionList, withDeclaredGameOptions } from '../../session/game-option-selection.js';
import { tutorialStartOptions } from '../lib/player-options.js';

// Three levels up reaches the repo root from src/ or dist/, so this file must stay in src/cli/commands/.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const cliMonorepoRoot = resolve(__dirname, '..', '..', '..');

// Derived from package.json exports, not a hand map: a hand copy drifted and left world projects unable to resolve boardsmith/world.
let sourceEntries: ReadonlyMap<string, string> | null = null;

export function boardsmithSourceEntries(): ReadonlyMap<string, string> {
  if (sourceEntries !== null) return sourceEntries;

  const manifestPath = join(cliMonorepoRoot, 'package.json');
  let manifest: { exports?: Record<string, unknown> };
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { exports?: Record<string, unknown> };
  } catch (error) {
    throw new Error(
      `Could not read ${manifestPath}, so 'boardsmith/...' imports cannot be resolved from ` +
        `source. This is the BoardSmith checkout's own manifest and it is where every ` +
        `entrypoint is declared: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const declared = Object.entries(manifest.exports ?? {});
  if (declared.length === 0) {
    throw new Error(
      `${manifestPath} declares no "exports", so nothing says what 'boardsmith/...' means. ` +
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
      subpath === '.' ? 'boardsmith' : `boardsmith/${subpath.replace(/^\.\//, '')}`,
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
        // No-op: let normal resolution handle boardsmith imports
      },
    };
  }

  return {
    name: 'boardsmith-resolve',
    setup(esbuildBuild) {
      esbuildBuild.onResolve({ filter: /^boardsmith(\/.*)?$/ }, (args) => {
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

export class UnimportedRedirectError extends Error {
  constructor(readonly files: string[]) {
    super(`The rules never import ${files.join(' or ')}, so replacing it would change nothing.`);
  }
}

const REDIRECTING = Symbol('boardsmith-redirecting');

function redirectPlugin(redirects: ReadonlyMap<string, string>, imported: Set<string>): EsbuildPlugin {
  return {
    name: 'boardsmith-redirect',
    setup(esbuildBuild) {
      esbuildBuild.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData === REDIRECTING) return undefined;
        const found = await esbuildBuild.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          resolveDir: args.resolveDir,
          namespace: args.namespace,
          pluginData: REDIRECTING,
        });
        const replacement = found.errors.length > 0 ? undefined : redirects.get(found.path);
        if (replacement === undefined) return undefined;
        imported.add(found.path);
        return { path: replacement, namespace: found.namespace };
      });
    },
  };
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export async function loadGameDefinition(
  rulesPath: string,
  tempDir: string,
  context: 'monorepo' | 'standalone',
  gameOptions: unknown,
): Promise<GameDefinition> {
  const module = await importRuntimeBundle({ rulesPath, tempDir, name: 'definition', context, gameOptions, exports: [] });
  return module.gameDefinition;
}

// The game's page imports this same export, so what dev, build and validate check is what players run.
export async function loadRealtimeGame(
  cwd: string,
  config: { paths?: { rules?: string } },
  command: 'dev' | 'build' | 'validate',
): Promise<RealtimeGame<unknown, InputValue>> {
  const rulesPath = resolveRulesDir(cwd, config);
  requireRulesIndex(rulesPath);
  return withCommandBuildDir(cwd, command, (tempDir) => importRealtimeGame(rulesPath, tempDir, getProjectContext(cwd)));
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
        'Reinstall boardsmith so the package is whole',
    );
  }
  return file;
}

export function cliSourceFile(pathUnderCli: string): string {
  return packageSourceFile(join('cli', pathUnderCli));
}

function installedBoardsmith(rulesPath: string): string | undefined {
  for (let dir = rulesPath; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', 'boardsmith');
    if (existsSync(candidate)) return realpathSync.native(candidate);
    if (dirname(dir) === dir) return undefined;
  }
}

// Each install brings its own engine, so CLI code would test the rules' elements against classes they are not instances of (#696).
function requireOneBoardsmith(rulesPath: string, inputs: readonly string[]): void {
  const game = installedBoardsmith(rulesPath);
  const cliAsBundled = realpathSync(resolve(dirname(cliSourceFile('cli.ts')), '..', '..'));
  // The case on disk, so a link or a command typed in other case on macOS is still the same install.
  const cli = realpathSync.native(cliAsBundled);
  if (game === undefined || game === cli || !inputs.some((input) => input.startsWith(cliAsBundled + sep))) return;
  throw new Error(
    `This game's rules import boardsmith from ${game}, but this boardsmith command runs from ${cli}. ` +
      'The command builds its own code into the rules bundle, so the bundle would hold two copies of the engine ' +
      "that do not recognise each other's elements. Run the game's own boardsmith from the game's directory " +
      `(npx boardsmith ...), or install this boardsmith into the game (npm install ${cli}).`,
  );
}

// What each backend's bundle exports besides gameDefinition: the entry points the platform calls (#1948).
const SERVER_ENTRIES: Record<'table' | 'world', (glue: string) => string[]> = {
  table: (glue) => [
    `import { tableExecute } from ${glue};`,
    `export { buildExternalReport, executeOp, parseExecutorOp, searchBotPosition } from ${glue};`,
    'export const execute = tableExecute(gameDefinition);',
  ],
  world: (glue) => [
    `import { createWorldChild } from ${glue};`,
    'export const worldChild = (host) => createWorldChild(gameDefinition, host);',
  ],
};

function definitionExport(rulesPath: string, gameOptions: unknown): string[] {
  const declarations = parseGameOptionList(gameOptions);
  return [
    `import * as rules from ${JSON.stringify(toPosix(join(rulesPath, 'index.ts')))};`,
    `export const gameDefinition = rules.gameDefinition && { ...rules.gameDefinition, [Symbol.for(${JSON.stringify(DECLARED_GAME_OPTIONS_KEY)})]: ${JSON.stringify(declarations)} };`,
  ];
}

// What a published game runs in the browser or on the platform: one file, minified, requiring nothing.
async function bundleForRelease(args: {
  name: string;
  entry: string[];
  tempDir: string;
  context: 'monorepo' | 'standalone';
  format: 'cjs' | 'iife';
  rulesPath?: string;
}): Promise<string> {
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
    // A snapshot names each element by its class's `name`, so minifying must not rename a class (#1549).
    keepNames: true,
    // A published game always runs in production mode, whatever the host's environment says.
    define: {
      'import.meta.env': JSON.stringify({ MODE: 'production', DEV: false, PROD: true }),
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    logLevel: 'silent',
    plugins: [boardsmithResolvePlugin(args.context), rawImportPlugin],
  });
  if (args.context === 'standalone' && args.rulesPath !== undefined) {
    requireOneBoardsmith(args.rulesPath, Object.keys(metafile.inputs).map((input) => resolve(workingDir, input)));
  }
  return outputFiles[0]!.text;
}

// The rules.js a game publishes: its rules, the engine and the platform's entry points, requiring nothing (#1948).
export async function buildServerBundle(args: {
  rulesPath: string;
  tempDir: string;
  context: 'monorepo' | 'standalone';
  backend: 'table' | 'world';
  gameOptions: unknown;
}): Promise<string> {
  const glue = JSON.stringify(toPosix(packageSourceFile(`server/${args.backend}.ts`)));
  return bundleForRelease({
    ...args,
    name: 'server',
    entry: [...definitionExport(args.rulesPath, args.gameOptions), ...SERVER_ENTRIES[args.backend](glue)],
    format: 'cjs',
  });
}

const TUTORIAL_HTML = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>Tutorial</title>',
  '<style>',
  ':root{color-scheme:light dark}',
  'html,body{margin:0;height:100%}',
  'body{display:flex;flex-direction:column;font:16px/1.5 system-ui,sans-serif}',
  'iframe{display:block;flex:1;min-height:0;width:100%;border:0}',
  '.tutorial-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:calc(6px + var(--safe-top,0px)) calc(12px + var(--safe-right,0px)) 6px calc(12px + var(--safe-left,0px))}',
  '.tutorial-view,body>p{box-sizing:border-box;flex:1;min-height:0;width:100%;max-width:42rem;margin:0;overflow:auto;padding:calc(16px + var(--safe-top,0px)) calc(16px + var(--safe-right,0px)) calc(16px + var(--safe-bottom,0px)) calc(16px + var(--safe-left,0px))}',
  '.tutorial-actions{display:flex;flex-wrap:wrap;gap:8px}',
  'ol{padding-left:1.5rem}li{margin:6px 0}',
  'button{font:inherit;min-height:44px;padding:8px 12px;cursor:pointer}',
  'h1:focus{outline:none}',
  ':focus-visible{outline:3px solid #2563eb;outline-offset:2px}',
  '</style>',
  '</head>',
  '<body>',
  '<script src="./tutorial.js"></script>',
  '</body>',
  '</html>',
  '',
].join('\n');

// The files that play a game's tutorial in the browser with no server, beside its index.html; none for a game with no tutorial (#1954).
export async function buildTutorialSurface(args: {
  rulesPath: string;
  tempDir: string;
  context: 'monorepo' | 'standalone';
  backend: 'table' | 'world';
  config: { gameOptions?: unknown; playerOptions?: unknown; colorPalette?: unknown };
  definition: GameDefinition;
}): Promise<Record<'tutorial.html' | 'tutorial.js' | 'tutorial-worker.js', string> | undefined> {
  const { tutorial } = args.definition;
  // The worker hosts a table, so a world game's rules would run on the wrong host.
  if (tutorial === undefined || args.backend !== 'table') return undefined;
  const seated = (learnerSeat: number) => tutorialStartOptions({ ...args.definition, tutorial: { learnerSeat } }, args.config);
  const startOptions = Object.fromEntries(
    'lessons' in tutorial
      ? tutorial.lessons.map(({ id, learnerSeat }) => [learnerSeat, withLessonNamed(id, () => seated(learnerSeat))])
      : [[tutorial.learnerSeat, seated(tutorial.learnerSeat)]],
  );
  const worker = JSON.stringify(toPosix(cliSourceFile('tutorial-host/worker.ts')));
  return {
    'tutorial.html': TUTORIAL_HTML,
    'tutorial.js': await bundleForRelease({
      name: 'tutorial-page',
      entry: [`import ${JSON.stringify(toPosix(cliSourceFile('tutorial-host/page.ts')))};`],
      tempDir: args.tempDir,
      context: args.context,
      format: 'iife',
    }),
    'tutorial-worker.js': await bundleForRelease({
      ...args,
      name: 'tutorial-worker',
      entry: [
        ...definitionExport(args.rulesPath, args.config.gameOptions),
        `import { serveTutorial } from ${worker};`,
        `serveTutorial(gameDefinition, ${JSON.stringify(startOptions)}, self);`,
      ],
      format: 'iife',
    }),
  };
}

function withLessonNamed<T>(lessonId: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new Error(`Tutorial lesson '${lessonId}': ${error instanceof Error ? error.message : String(error)}`);
  }
}

// The platform runs rules.js the same way: as CommonJS with nothing to require, so a bundle that names any module fails here first.
export function evaluateServerBundle(code: string): Record<string, unknown> {
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const refuse = (id: string): never => {
    throw new Error(
      `rules.js asks for the module '${id}', but the platform gives a game's server bundle nothing to load: ` +
        'the engine and every dependency must be inside it. Rebuild it with `boardsmith build`.',
    );
  };
  compileFunction(code, ['module', 'exports', 'require'], { filename: 'rules.js' })(module, module.exports, refuse);
  return module.exports;
}

interface RuntimeBundleArgs {
  rulesPath: string;
  tempDir: string;
  name: string;
  context: 'monorepo' | 'standalone';
  exports: readonly string[];
  redirects?: ReadonlyMap<string, string>;
}

export async function buildRuntimeBundle(args: RuntimeBundleArgs): Promise<string> {
  const rulesIndexPath = join(args.rulesPath, 'index.ts');
  const entryPath = join(args.tempDir, `${args.name}-entry.ts`);
  writeFileSync(
    entryPath,
    [
      `import * as rules from ${JSON.stringify(toPosix(rulesIndexPath))};`,
      'export const gameDefinition = rules.gameDefinition;',
      ...args.exports,
    ].join(
      '\n',
    ),
  );
  // The real path, so Node resolves the map's relative sources from where esbuild wrote them (macOS links /tmp and /var).
  const workingDir = realpathSync(args.tempDir);
  const bundlePath = join(workingDir, `${args.name}-bundle.mjs`);
  const redirects = args.redirects ?? new Map<string, string>();
  const redirected = new Set<string>();

  const { metafile } = await build({
    // The metafile's inputs are relative to this; esbuild's default is the cwd its service started in (#1732).
    absWorkingDir: workingDir,
    entryPoints: [entryPath],
    metafile: true,
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: bundlePath,
    // A snapshot names each element by its class's `name`, so a class esbuild renames apart must keep it, as `build` does (#1549).
    keepNames: true,
    sourcemap: 'inline',
    sourcesContent: false,
    logLevel: 'silent',
    plugins: [
      ...(redirects.size > 0 ? [redirectPlugin(redirects, redirected)] : []),
      boardsmithResolvePlugin(args.context),
      rawImportPlugin,
    ],
  });
  const unused = [...redirects.keys()].filter((path) => !redirected.has(path));
  if (unused.length > 0) throw new UnimportedRedirectError(unused);
  if (args.context === 'standalone') {
    requireOneBoardsmith(args.rulesPath, Object.keys(metafile.inputs).map((input) => resolve(workingDir, input)));
  }
  return bundlePath;
}

async function importBundle(bundlePath: string): Promise<Record<string, unknown>> {
  process.setSourceMapsEnabled(true);
  // Cache-busted with load, not t: Vite strips a t= query as its HMR timestamp, so a rules reload re-ran the old rules.
  return (await import(`${pathToFileURL(bundlePath).href}?load=${Date.now()}`)) as Record<string, unknown>;
}

export async function importRuntimeBundle(
  args: RuntimeBundleArgs & {
    gameOptions: unknown;
  },
): Promise<{ gameDefinition: GameDefinition; bundlePath: string } & Record<string, unknown>> {
  const bundlePath = await buildRuntimeBundle(args);
  const module = await importBundle(bundlePath);

  if (!module.gameDefinition) {
    throw new Error('Rules module must export a gameDefinition');
  }

  return {
    ...module,
    gameDefinition: withDeclaredGameOptions(module.gameDefinition as GameDefinition, args.gameOptions),
    bundlePath,
  };
}
