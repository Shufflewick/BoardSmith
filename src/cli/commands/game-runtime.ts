import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname, extname, sep } from 'node:path';
import { build, type Loader, type Plugin as EsbuildPlugin } from 'esbuild';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import ts from 'typescript';

import type { GameDefinition } from '../../session/index.js';
import type { GameRules } from '../../next/index.js';
import { shipsBot } from '../../session/capabilities.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';
import { requireRulesIndex, resolveRulesDir } from '../lib/game-project.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { getProjectContext } from '../lib/project-context.js';
import { DECLARED_GAME_OPTIONS_KEY, parseGameOptionList, withDeclaredGameOptions } from '../../session/game-option-selection.js';
import { soloStartOptions, tutorialStartOptions } from '../lib/player-options.js';
import { moduleStateViolations } from '../lib/module-state.js';
import { themeCSS } from '../../ui/theme.js';
import { RulesError } from '../dev-host/rules-worker.js';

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

const LOADERS: Readonly<Record<string, Loader>> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
};

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false);

function namesItself(node: ts.ClassLikeDeclaration): boolean {
  return node.members.some((member) => hasModifier(member, ts.SyntaxKind.StaticKeyword)
    && member.name !== undefined && ts.isIdentifier(member.name) && member.name.text === 'name');
}

// The name JavaScript gives the class: its own, else the binding it is written into, which a minifier renames.
function sourceName(node: ts.ClassLikeDeclaration): string | undefined {
  if (node.name !== undefined) return node.name.text;
  const { parent } = node;
  if (ts.isClassDeclaration(node)) return hasModifier(node, ts.SyntaxKind.DefaultKeyword) ? 'default' : undefined;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(parent.left)) return parent.left.text;
  return undefined;
}

// A snapshot or a UI names a class as its source does; a getter, unlike a static block, lets an unused class be dropped, and before the closing brace it moves no column.
function withClassNames(path: string, source: string): string {
  if (!source.includes('class')) return source;
  const inserts: { at: number; name: string }[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && !hasModifier(node, ts.SyntaxKind.DeclareKeyword) && !namesItself(node)) {
      const name = sourceName(node);
      if (name !== undefined) inserts.push({ at: node.end - 1, name });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true));
  let out = source;
  for (const { at, name } of inserts.sort((a, b) => b.at - a.at)) {
    out = `${out.slice(0, at)};static get name(){return ${JSON.stringify(name)}}${out.slice(at)}`;
  }
  return out;
}

// esbuild's keepNames would do this too, but it wraps every function it names, closures made on every op included (#2018).
const classNamesPlugin: EsbuildPlugin = {
  name: 'boardsmith-class-names',
  setup(esbuildBuild) {
    const extensions = Object.keys(LOADERS).map((ext) => ext.slice(1)).join('|');
    esbuildBuild.onLoad({ filter: new RegExp(`\\.(${extensions})$`), namespace: 'file' }, (args) => ({
      contents: withClassNames(args.path, readFileSync(args.path, 'utf8')),
      loader: LOADERS[extname(args.path)],
    }));
  },
};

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
    // A snapshot names each element by its class's `name`, so minifying must not rename a class (#1549).
    plugins: [boardsmithResolvePlugin(args.context), rawImportPlugin, classNamesPlugin],
  });
  const inputs = Object.keys(metafile.inputs).map((input) => resolve(workingDir, input));
  if (args.context === 'standalone' && args.rulesPath !== undefined) requireOneBoardsmith(args.rulesPath, inputs);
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

// The rules.js a game publishes: its rules, the engine and the platform's entry points, requiring nothing (#1948).
export async function buildServerBundle(args: {
  rulesPath: string;
  tempDir: string;
  context: 'monorepo' | 'standalone';
  backend: 'table' | 'world';
  gameOptions: unknown;
}): Promise<string> {
  const glue = JSON.stringify(toPosix(packageSourceFile(`server/${args.backend}.ts`)));
  const { code, inputs } = await bundleForRelease({
    ...args,
    name: 'server',
    entry: [...definitionExport(args.rulesPath, args.gameOptions), ...SERVER_ENTRIES[args.backend](glue)],
    format: 'cjs',
  });
  requireNoModuleState(inputs);
  return code;
}

// A rules bundle for a game written with boardsmith/next: the wire's members over JSON, from the game's `game` export, requiring nothing (#2052).
export async function buildNextBundle(args: { rulesPath: string; tempDir: string; context: 'monorepo' | 'standalone'; members: readonly string[] }): Promise<string> {
  const glue = JSON.stringify(toPosix(packageSourceFile('next/wire.ts')));
  const { code, inputs } = await bundleForRelease({
    ...args,
    name: 'next',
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

// The rules' `game` export, when they have one and no gameDefinition: a game written with boardsmith/next.
export async function loadNextGame(rulesPath: string, tempDir: string, context: 'monorepo' | 'standalone'): Promise<GameRules<unknown> | undefined> {
  const bundlePath = await buildRuntimeBundle({ rulesPath, tempDir, name: 'next-game', context, exports: ['export const game = rules.game;'] });
  const { game, gameDefinition } = await importRules(bundlePath);
  if (game === undefined || gameDefinition !== undefined) return undefined;
  if (!declaredWithNext(game)) {
    throw new Error(`${join(rulesPath, 'index.ts')} exports game, but it is not a game declared with boardsmith/next. Export the game \`rulesFor(schema).game({ ... })\` returns.`);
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

function declaredWithNext(game: unknown): game is GameRules<unknown> {
  const declared = game as Partial<GameRules<unknown>> | null;
  return typeof declared === 'object' && declared !== null && declared.schema?.kind === 'schema' && typeof declared.setup === 'function' && typeof declared.moves === 'object';
}

// The page frames the game shell, so it paints the shell's tokens and the game's own theme.css; it runs with no server, so it loads no font.
function browserSurfaceHtml(args: { title: string; gameTheme: string | undefined; extraCss: readonly string[]; script: string }): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${args.title}</title>`,
    // The id is the one applyTheme looks for, so a host's theme adds no second copy of Slate.
    '<style id="bsg-tokens">',
    themeCSS,
    '</style>',
    // Before the game's theme.css, so a game that fixes its colour-scheme keeps it (#2002).
    '<style>',
    ':root{color-scheme:light dark}',
    'html[data-theme=light]{color-scheme:light}',
    'html[data-theme=dark]{color-scheme:dark}',
    '</style>',
    ...(args.gameTheme === undefined ? [] : ['<style>', args.gameTheme, '</style>']),
    '<style>',
    'html,body{margin:0;height:100%;background:var(--bsg-bg);color:var(--bsg-ink)}',
    'body{display:flex;flex-direction:column;font:var(--bsg-text-base)/var(--bsg-line-normal) var(--bsg-font);-webkit-font-smoothing:antialiased}',
    'iframe{display:block;flex:1;min-height:0;width:100%;border:0}',
    'button{font:inherit;font-weight:600;min-height:44px;padding:8px var(--bsg-s4);border:1px solid transparent;border-radius:var(--bsg-r-md);cursor:pointer}',
    ':focus-visible{outline:3px solid var(--bsg-accent);outline-offset:2px}',
    ...args.extraCss,
    '</style>',
    '</head>',
    '<body>',
    `<script src="${args.script}"></script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

const tutorialHtml = (gameTheme: string | undefined) => browserSurfaceHtml({
  title: 'Tutorial',
  gameTheme,
  script: './tutorial.js',
  extraCss: [
    // The bar's right padding keeps its controls out of the host's top-right corner, as the game shell does (#1548).
    '.tutorial-bar{display:flex;flex-wrap:wrap;align-items:center;gap:var(--bsg-s2) var(--bsg-s3);padding:calc(6px + var(--safe-top,0px)) calc(var(--bsg-s3) + var(--safe-right,0px) + var(--bsg-host-corner-width)) 6px calc(var(--bsg-s3) + var(--safe-left,0px));background:var(--bsg-surface);border-bottom:1px solid var(--bsg-line);font-size:var(--bsg-text-sm);color:var(--bsg-ink-2)}',
    '.tutorial-bar>span{flex:1;min-width:0}',
    // The host's bar over the lessons and results takes the top safe area, so the view below it does not again (#2085).
    '.tutorial-host-bar{display:flex;flex-wrap:wrap;align-items:center;gap:var(--bsg-s2);padding:calc(6px + var(--safe-top,0px)) calc(var(--bsg-s3) + var(--safe-right,0px)) 6px calc(var(--bsg-s3) + var(--safe-left,0px));background:var(--bsg-surface);border-bottom:1px solid var(--bsg-line)}',
    '.tutorial-host-bar[hidden]{display:none}',
    '.tutorial-host-bar>a{display:inline-flex;align-items:center;min-height:44px;padding:0 var(--bsg-s4);font-weight:600;color:var(--bsg-ink)}',
    '.tutorial-host-bar:not([hidden])+.tutorial-view{padding-top:var(--bsg-s6)}',
    '.tutorial-host-unread{display:inline-block;min-width:1.25rem;padding:0 6px;border-radius:var(--bsg-r-pill);background:var(--bsg-accent-2);color:var(--bsg-accent-ink);font-size:var(--bsg-text-xs)}',
    '.tutorial-host-news{flex:1 1 100%;display:flex;flex-wrap:wrap;align-items:center;gap:var(--bsg-s1) var(--bsg-s3);margin:0;font-size:var(--bsg-text-sm);color:var(--bsg-ink)}',
    // The view scrolls at the screen edge; its inline padding centers a 42rem column inside it.
    '.tutorial-view{box-sizing:border-box;flex:1;min-height:0;width:100%;overflow:auto;counter-reset:lesson;padding:calc(var(--bsg-s6) + var(--safe-top,0px)) max(calc(var(--bsg-s4) + var(--safe-right,0px)),calc((100% - 42rem) / 2)) calc(var(--bsg-s6) + var(--safe-bottom,0px)) max(calc(var(--bsg-s4) + var(--safe-left,0px)),calc((100% - 42rem) / 2))}',
    'h1{margin:0 0 var(--bsg-s5);font:700 var(--bsg-text-2xl)/var(--bsg-line-tight) var(--bsg-display);letter-spacing:-.01em}',
    'h2{margin:var(--bsg-s6) 0 var(--bsg-s3);font-size:var(--bsg-text-sm);font-weight:600;color:var(--bsg-ink-2)}',
    '.tutorial-view>p{margin:0 0 var(--bsg-s4);color:var(--bsg-ink-2)}',
    '.tutorial-view>[role=alert]{padding:var(--bsg-s3) var(--bsg-s4);border-left:3px solid var(--bsg-danger);border-radius:var(--bsg-r-sm);background:var(--bsg-surface);color:var(--bsg-ink)}',
    '.tutorial-actions{display:flex;flex-wrap:wrap;gap:var(--bsg-s2)}',
    '.tutorial-primary{background:var(--bsg-accent-2);color:var(--bsg-accent-ink)}',
    '.tutorial-primary:hover{background:var(--bsg-accent);background:color-mix(in srgb,var(--bsg-accent-2) 85%,var(--bsg-ink))}',
    '.tutorial-secondary{background:var(--bsg-surface);color:var(--bsg-ink);border-color:var(--bsg-line-2)}',
    '.tutorial-secondary:hover{background:var(--bsg-surface-2)}',
    // A course is a sequence, so each lesson carries its place in it; a completed one shows a check instead.
    'ol{list-style:none;margin:0;padding:0;display:grid;gap:var(--bsg-s2)}',
    'li{counter-increment:lesson;position:relative;display:flex;align-items:center;gap:var(--bsg-s3)}',
    "li::before{content:counter(lesson);flex:none;display:grid;place-items:center;box-sizing:border-box;width:2rem;height:2rem;border:2px solid var(--bsg-line-2);border-radius:var(--bsg-r-pill);font-size:var(--bsg-text-sm);font-weight:700;font-variant-numeric:tabular-nums;color:var(--bsg-ink-2)}",
    "li:has(.tutorial-badge--completed)::before{content:'\\2713';content:'\\2713' / '';background:var(--bsg-ok);border-color:var(--bsg-ok);color:var(--bsg-bg)}",
    'li:has(.tutorial-badge--recommended)::before{border-color:var(--bsg-accent);color:var(--bsg-ink)}',
    'li>button{flex:1;min-width:0;text-align:left}',
    'li:has(.tutorial-badge)>button{padding-right:7.5rem}',
    'li:has(.tutorial-badge--recommended)>button{border-color:var(--bsg-accent);box-shadow:inset 3px 0 0 var(--bsg-accent)}',
    '.tutorial-badge{position:absolute;right:var(--bsg-s3);padding:2px 10px;border-radius:var(--bsg-r-pill);font-size:var(--bsg-text-xs);font-weight:700;pointer-events:none}',
    '.tutorial-badge--recommended{background:var(--bsg-accent-2);color:var(--bsg-accent-ink)}',
    '.tutorial-badge--completed{background:var(--bsg-surface-3);background:color-mix(in srgb,var(--bsg-ok) 20%,transparent);color:var(--bsg-ink)}',
    'h1:focus{outline:none}',
  ],
});

const soloHtml = (gameTheme: string | undefined) => browserSurfaceHtml({
  title: 'Solo Game',
  gameTheme,
  script: './solo.js',
  extraCss: [
    '.solo-view{box-sizing:border-box;flex:1;min-height:0;width:100%;overflow:auto;padding:calc(var(--bsg-s6) + var(--safe-top,0px)) max(calc(var(--bsg-s4) + var(--safe-right,0px)),calc((100% - 42rem) / 2)) calc(var(--bsg-s6) + var(--safe-bottom,0px)) max(calc(var(--bsg-s4) + var(--safe-left,0px)),calc((100% - 42rem) / 2))}',
    '.solo-view>[role=alert]{margin:0 0 var(--bsg-s4);padding:var(--bsg-s3) var(--bsg-s4);border-left:3px solid var(--bsg-danger);border-radius:var(--bsg-r-sm);background:var(--bsg-surface);color:var(--bsg-ink)}',
    '.solo-primary{background:var(--bsg-accent-2);color:var(--bsg-accent-ink)}',
    '.solo-primary:hover{background:var(--bsg-accent);background:color-mix(in srgb,var(--bsg-accent-2) 85%,var(--bsg-ink))}',
  ],
});

interface BrowserSurfaceArgs {
  rulesPath: string;
  tempDir: string;
  context: 'monorepo' | 'standalone';
  backend: 'table' | 'world';
  config: { gameOptions?: unknown; playerOptions?: unknown; colorPalette?: unknown };
  definition: GameDefinition;
  // The game's own theme.css, built, so its palette reaches the host page (#2001).
  gameTheme: string | undefined;
}

// The files that play a game's tutorial in the browser with no server, beside its index.html; none for a game with no tutorial (#1954).
export async function buildTutorialSurface(
  args: BrowserSurfaceArgs,
): Promise<Record<'tutorial.html' | 'tutorial.js' | 'tutorial-worker.js', string> | undefined> {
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
    'tutorial.html': tutorialHtml(args.gameTheme),
    'tutorial.js': (await bundleForRelease({
      name: 'tutorial-page',
      entry: [`import ${JSON.stringify(toPosix(cliSourceFile('tutorial-host/page.ts')))};`],
      tempDir: args.tempDir,
      context: args.context,
      format: 'iife',
    })).code,
    'tutorial-worker.js': (await bundleForRelease({
      ...args,
      name: 'tutorial-worker',
      entry: [
        ...definitionExport(args.rulesPath, args.config.gameOptions),
        `import { serveTutorial } from ${worker};`,
        `serveTutorial(gameDefinition, ${JSON.stringify(startOptions)}, self);`,
      ],
      format: 'iife',
    })).code,
  };
}

// The files that play a solo run in the browser with no server, beside index.html; none for a world game or a multiplayer game without bots (#2022).
export async function buildSoloSurface(
  args: BrowserSurfaceArgs & { onSkipped?: (warning: string) => void },
): Promise<Record<'solo.html' | 'solo.js' | 'solo-worker.js', string> | undefined> {
  if (args.backend !== 'table') return undefined;
  const { minPlayers } = args.definition;
  if (!Number.isInteger(minPlayers) || minPlayers! < 1) return undefined;
  if (minPlayers! > 1 && !shipsBot(args.definition)) return undefined;
  let startOptions: ReturnType<typeof soloStartOptions>;
  try {
    startOptions = soloStartOptions(args.definition, args.config);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    (args.onSkipped ?? ((message: string) => console.warn(message)))(`Skipping solo.html: ${reason}`);
    return undefined;
  }
  const worker = JSON.stringify(toPosix(cliSourceFile('solo-host/worker.ts')));
  return {
    'solo.html': soloHtml(args.gameTheme),
    'solo.js': (await bundleForRelease({
      name: 'solo-page',
      entry: [`import ${JSON.stringify(toPosix(cliSourceFile('solo-host/page.ts')))};`],
      tempDir: args.tempDir,
      context: args.context,
      format: 'iife',
    })).code,
    'solo-worker.js': (await bundleForRelease({
      ...args,
      name: 'solo-worker',
      entry: [
        ...definitionExport(args.rulesPath, args.config.gameOptions),
        `import { serveSolo } from ${worker};`,
        `serveSolo(gameDefinition, ${JSON.stringify(startOptions)}, self);`,
      ],
      format: 'iife',
    })).code,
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
export function evaluateServerBundle(code: string, crypto: Crypto = globalThis.crypto): Record<string, unknown> {
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const refuse = (id: string): never => {
    throw new Error(
      `rules.js asks for the module '${id}', but the platform gives a game's server bundle nothing to load: ` +
        'the engine and every dependency must be inside it. Rebuild it with `boardsmith build`.',
    );
  };
  compileFunction(code, ['module', 'exports', 'require', 'crypto'], { filename: 'rules.js' })(module, module.exports, refuse, crypto);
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
    sourcemap: 'inline',
    sourcesContent: false,
    logLevel: 'silent',
    plugins: [
      ...(redirects.size > 0 ? [redirectPlugin(redirects, redirected)] : []),
      boardsmithResolvePlugin(args.context),
      rawImportPlugin,
      // A snapshot names each element by its class's `name`, so a class esbuild renames apart must keep it, as `build` does (#1549).
      classNamesPlugin,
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
