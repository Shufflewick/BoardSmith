import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { InlineConfig, Plugin, PluginOption } from 'vite';
import { packageSourceFile } from '../commands/game-runtime.js';
import { toPosix } from './posix-path.js';
import { collectSourceFiles } from './source-files.js';
import { escapeHtml } from './project-scaffold.js';
import { UI_ENTRY, UI_FILE } from './game-project.js';
import { STATE_VIEW, STATE_VIEW_PARAM } from '../dev-host/state-view.js';
import type { GameRules } from '../../stepped/index.js';

const ENTRY = '/@boardsmith/stepped-page.ts';
const ENTRY_ID = '\0boardsmith-stepped-page';
const REALTIME_ENTRY = '/@boardsmith/realtime-page.ts';
const REALTIME_ENTRY_ID = '\0boardsmith-realtime-page';
const TUTORIAL_ENTRY = '/@boardsmith/stepped-tutorial.ts';
const TUTORIAL_ENTRY_ID = '\0boardsmith-stepped-tutorial';
const SOLO_ENTRY = '/@boardsmith/stepped-solo.ts';
const SOLO_ENTRY_ID = '\0boardsmith-stepped-solo';
// Not \0 ids: Vite bundles a worker from its id with the query cut off, in a build of its own that resolves it again.
const LESSON_WORKER = '/@boardsmith/stepped-lesson-worker.ts';
const SOLO_WORKER = '/@boardsmith/stepped-solo-worker.ts';
// Vite's own plugin loads the ?worker import, the wrapper that starts the worker; this plugin loads only the worker's module.
const WORKER_IMPORT = /[?&](?:worker|sharedworker)(?:&|$)/;

// The page that plays a game's tutorial in the browser, beside the table page it frames; only a game with a tutorial has one.
export const STEPPED_TUTORIAL = 'tutorial.html';

// The page that plays one player's game in the browser against bots; the platform offers a game solo when its build has one.
export const STEPPED_SOLO = 'solo.html';

// One player can start it alone, or bots can fill its other seats.
const playsSolo = (game: GameRules<unknown>): boolean => game.world !== true && (game.players.min === 1 || game.bot !== undefined);

// The file a build ships the page as: the platform loads a world's page from world.html and a table's from index.html.
export function steppedPageFile(game: GameRules<unknown>): string {
  return game.world === true ? 'world.html' : UI_ENTRY;
}

// The one page a build ships and dev serves; its entry says what it mounts.
function pageHtml(title: string, entry: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><link rel="icon" href="data:,">',
    `<title>${escapeHtml(title)}</title><style>body { margin: 0; }</style></head>`,
    `<body><div id="app"></div><script type="module" src="${entry}"></script></body>`,
    '</html>',
    '',
  ].join('\n');
}

const mountOptions = (game: GameRules<unknown>, firstTurnTip: string | undefined): string =>
  `${game.world === true ? ', world: true' : ''}${game.waitingMarker === false ? ', marksWaiting: false' : ''}${firstTurnTip === undefined ? '' : `, firstTurnTip: ${JSON.stringify({ text: firstTurnTip, game: game.name })}`}`;

const builtUi = `const ui = import.meta.glob(${JSON.stringify(`/${UI_FILE}`)}, { eager: true })[${JSON.stringify(`/${UI_FILE}`)}];`;

// A glob, not an import, so dev notices the file added or deleted while it runs.
const entryModule = (game: GameRules<unknown>, firstTurnTip: string | undefined, serving: boolean): string => {
  const file = JSON.stringify(`/${UI_FILE}`);
  // Dev's "Show state, not board" works while the file cannot load; a build always mounts it.
  const mounted = serving
    ? [
        `const stateView = new URLSearchParams(location.search).get(${JSON.stringify(STATE_VIEW_PARAM)}) === ${JSON.stringify(STATE_VIEW)};`,
        `const files = import.meta.glob(${file});`,
        `const loading = files[${file}]?.();`,
        "const ui = await (stateView ? loading?.catch((error) => console.warn('[boardsmith] The state view shows without src/ui/index.ts, which could not be loaded:', error)) : loading);",
      ]
    : [builtUi];
  return [
    `import { mountTable } from ${JSON.stringify(toPosix(packageSourceFile('stepped/ui/frame.ts')))};`,
    ...mounted,
    `mountTable('#app', { ui${serving ? ', stateView' : ''}${mountOptions(game, firstTurnTip)} });`,
    '',
  ].join('\n');
};

const rulesImport = (rulesPath: string, name: 'game' | 'realtimeGame' = 'game'): string => `import { ${name} } from ${JSON.stringify(toPosix(join(rulesPath, 'index.ts')))};`;

// A lesson's rules, work and bot search run in a worker the build ships as a file of its own beside the page, so a host's script policy of 'self' lets it load.
const tutorialEntryModule = (rulesPath: string): string =>
  [
    rulesImport(rulesPath),
    `import { mountTutorial } from ${JSON.stringify(toPosix(packageSourceFile('stepped/ui/tutorial-page.ts')))};`,
    `import LessonWorker from ${JSON.stringify(`${LESSON_WORKER}?worker`)};`,
    'mountTutorial(game, () => new LessonWorker());',
    '',
  ].join('\n');

// The game's own table page, on a run played in a worker as a lesson is.
const soloEntryModule = (game: GameRules<unknown>, firstTurnTip: string | undefined): string =>
  [
    `import { mountSolo } from ${JSON.stringify(toPosix(packageSourceFile('stepped/ui/solo-page.ts')))};`,
    `import SoloWorker from ${JSON.stringify(`${SOLO_WORKER}?worker`)};`,
    builtUi,
    `mountSolo('#app', { ui, seats: ${game.players.min}${mountOptions(game, firstTurnTip)} }, () => new SoloWorker());`,
    '',
  ].join('\n');

const workerModule = (rulesPath: string, serve: string, file: string): string =>
  [rulesImport(rulesPath), `import { ${serve} } from ${JSON.stringify(toPosix(packageSourceFile(file)))};`, `${serve}(game, self);`, ''].join('\n');

export const steppedPageHtml = (title: string): string => pageHtml(title, ENTRY);
export const realtimePageHtml = (title: string): string => pageHtml(title, REALTIME_ENTRY);
export const steppedTutorialHtml = (title: string): string => pageHtml(`${title}: tutorial`, TUTORIAL_ENTRY);

// The pages a build ships, by file: the table page, the tutorial page when the game has a tutorial, and the solo page when one player can play it.
export function steppedPageFiles(game: GameRules<unknown>): ReadonlyMap<string, string> {
  return new Map([
    [steppedPageFile(game), steppedPageHtml(game.name)],
    ...(game.tutorial === undefined ? [] : [[STEPPED_TUTORIAL, steppedTutorialHtml(game.name)] as const]),
    ...(playsSolo(game) ? [[STEPPED_SOLO, pageHtml(`${game.name}: solo`, SOLO_ENTRY)] as const] : []),
  ]);
}

export const steppedPages = (cwd: string, game: GameRules<unknown>): ReadonlyMap<string, string> => new Map([...steppedPageFiles(game)].map(([file, html]) => [join(cwd, file), html]));

// The page entries, generated so every game mounts its board, its tutorial and its solo page the same way; each page is served as the HTML at its path.
function steppedPagePlugin(cwd: string, rulesPath: string, game: GameRules<unknown>, firstTurnTip: string | undefined): Plugin {
  const pages = steppedPages(cwd, game);
  const entries = new Map([[ENTRY, ENTRY_ID], [TUTORIAL_ENTRY, TUTORIAL_ENTRY_ID], [SOLO_ENTRY, SOLO_ENTRY_ID]]);
  const workers = new Map([
    [LESSON_WORKER, workerModule(rulesPath, 'serveLesson', 'stepped/ui/tutorial-worker.ts')],
    [SOLO_WORKER, workerModule(rulesPath, 'serveSolo', 'stepped/ui/solo-worker.ts')],
  ]);
  const workerNamed = (id: string): string | undefined => workers.get(id.split('?')[0]!);
  let serving = false;
  return {
    name: 'boardsmith:stepped-page',
    enforce: 'pre',
    configResolved: (config) => {
      serving = config.command === 'serve';
    },
    resolveId: (id) => entries.get(id) ?? (pages.has(id) || workerNamed(id) !== undefined ? id : undefined),
    load: (id) => {
      const worker = workerNamed(id);
      if (worker !== undefined) return WORKER_IMPORT.test(id) ? undefined : worker;
      if (id === ENTRY_ID) return entryModule(game, firstTurnTip, serving);
      if (id === TUTORIAL_ENTRY_ID) return tutorialEntryModule(rulesPath);
      return id === SOLO_ENTRY_ID ? soloEntryModule(game, firstTurnTip) : pages.get(id);
    },
  };
}

const realtimeEntryModule = (rulesPath: string, displayName: string): string =>
  [
    `import { mountRealtime } from ${JSON.stringify(toPosix(packageSourceFile('ui/realtime/page.ts')))};`,
    rulesImport(rulesPath, 'realtimeGame'),
    `import * as ui from ${JSON.stringify(`/${UI_FILE}`)};`,
    `mountRealtime('#app', { game: realtimeGame, displayName: ${JSON.stringify(displayName)}, ui });`,
    '',
  ].join('\n');

export const realtimePages = (cwd: string, displayName: string): ReadonlyMap<string, string> => new Map([[join(cwd, UI_ENTRY), realtimePageHtml(displayName)]]);

function realtimePagePlugin(cwd: string, rulesPath: string, displayName: string): Plugin {
  const pages = realtimePages(cwd, displayName);
  return {
    name: 'boardsmith:realtime-page',
    enforce: 'pre',
    resolveId: (id) => (id === REALTIME_ENTRY ? REALTIME_ENTRY_ID : pages.has(id) ? id : undefined),
    load: (id) => (id === REALTIME_ENTRY_ID ? realtimeEntryModule(rulesPath, displayName) : pages.get(id)),
  };
}

export type PageConfig = InlineConfig & { readonly root: string; readonly plugins: PluginOption[] };

// Vite settings for a game's page, shared by build and dev so dev serves what a build ships.
async function pageConfig(cwd: string, plugin: Plugin): Promise<PageConfig> {
  // Loaded only when a page is built: plugin-vue picks Vue's development or production compiler from NODE_ENV as it loads.
  const { default: vue } = await import('@vitejs/plugin-vue');
  return {
    root: cwd,
    configFile: false,
    plugins: [vue({ template: { compilerOptions: { comments: false } } }), plugin],
    resolve: { dedupe: ['vue'] },
    // Every entry a board imports, so it shares the page's module state, such as the gear's settings, instead of a pre-bundled copy.
    optimizeDeps: { include: ['vue'], exclude: ['@boardsmith/engine/stepped', '@boardsmith/engine/stepped/ui', '@boardsmith/engine/realtime', '@boardsmith/engine/ui', '@boardsmith/engine/client'] },
  };
}

// The tip is boardsmith.json's, checked and trimmed.
export async function steppedPageConfig(cwd: string, rulesPath: string, game: GameRules<unknown>, firstTurnTip: string | undefined): Promise<PageConfig> {
  const plugin = () => steppedPagePlugin(cwd, rulesPath, game, firstTurnTip);
  return { ...(await pageConfig(cwd, plugin())), worker: { format: 'es', plugins: () => [plugin()] } };
}

export const realtimePageConfig = (cwd: string, rulesPath: string, displayName: string): Promise<PageConfig> => pageConfig(cwd, realtimePagePlugin(cwd, rulesPath, displayName));

function strayPageProblem(cwd: string, game?: GameRules<unknown>): string | undefined {
  const pages = game === undefined ? [UI_ENTRY] : [...steppedPageFiles(game).keys()];
  const page = pages.map((file) => join(cwd, file)).find((file) => existsSync(file));
  if (page !== undefined) return `BoardSmith builds a game's pages itself, so ${page} would never be shown. Move any styles it holds into a CSS file src/ui/index.ts imports, then delete it: the game's own UI is what ${UI_FILE} gives defineUi.`;
  if (existsSync(join(cwd, UI_FILE))) return undefined;
  const unused = collectSourceFiles(join(cwd, 'src', 'ui'))[0];
  if (unused === undefined) return undefined;
  return `The page shows only what ${UI_FILE} default-exports, and there is no such file, so ${unused} would never be shown. Create it with \`export default defineUi<typeof game>({ board: Board });\`, giving defineUi what the folder holds, or delete the folder's code.`;
}

// Without a game, the project is a real-time one.
export function refuseStrayPage(cwd: string, game?: GameRules<unknown>): void {
  const problem = strayPageProblem(cwd, game);
  if (problem !== undefined) throw new Error(problem);
}
