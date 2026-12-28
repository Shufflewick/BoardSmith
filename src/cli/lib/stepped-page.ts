import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { InlineConfig, Plugin } from 'vite';
import { packageSourceFile } from '../commands/game-runtime.js';
import { toPosix } from './posix-path.js';
import { escapeHtml } from './project-scaffold.js';
import { STATE_VIEW, STATE_VIEW_PARAM } from '../dev-host/state-view.js';
import type { GameRules } from '../../stepped/index.js';

// Where a boardsmith/stepped game keeps its board, if it has one; the page shows the action panel either way.
export const STEPPED_BOARD = 'src/ui/Board.vue';

// Where a boardsmith/stepped game words its moves, prompts and options for the Action Panel, if it does: a default-exported Labels.
export const STEPPED_LABELS = 'src/ui/labels.ts';

// Where a boardsmith/stepped game names the moves its board makes from start to finish, if it does: a default-exported BoardCoverage. The Action Panel stays open for any other.
export const STEPPED_COVERAGE = 'src/ui/coverage.ts';

// Where a boardsmith/stepped game draws each player's stats in the shell's strip and cards, if it does: a component given { seat, compact }.
export const STEPPED_PLAYER_STATS = 'src/ui/PlayerStats.vue';

// Where a boardsmith/stepped game draws what needs the full width of each player's open card, if it does: a component given { seat }.
export const STEPPED_PLAYER_DETAILS = 'src/ui/PlayerDetails.vue';

// Where a boardsmith/stepped game declares its own player preferences for the game controls menu, if it does: a default-exported definePlayerPreferences result.
export const STEPPED_PREFERENCES = 'src/ui/preferences.ts';

const ENTRY = '/@boardsmith/stepped-page.ts';
const ENTRY_ID = '\0boardsmith-stepped-page';
const TUTORIAL_ENTRY = '/@boardsmith/stepped-tutorial.ts';
const TUTORIAL_ENTRY_ID = '\0boardsmith-stepped-tutorial';
// Not a \0 id: Vite bundles a worker from its id with the query cut off, in a build of its own that resolves it again.
const LESSON_WORKER = '/@boardsmith/stepped-lesson-worker.ts';
// Vite's own plugin loads the ?worker import, the wrapper that starts the worker; this plugin loads only the worker's module.
const WORKER_IMPORT = /[?&](?:worker|sharedworker)(?:&|$)/;

// The page that plays a game's tutorial in the browser, beside the table page it frames; only a game with a tutorial has one.
export const STEPPED_TUTORIAL = 'tutorial.html';


// The file a build ships the page as: the platform loads a world's page from world.html and a table's from index.html.
export function steppedPageFile(game: GameRules<unknown>): string {
  return game.world === true ? 'world.html' : 'index.html';
}

// The table page's HTML, or with the tutorial's entry the tutorial page's: the one a build ships and dev serves.
export function steppedPageHtml(title: string, entry: string = ENTRY): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>${escapeHtml(title)}</title><style>body { margin: 0; }</style></head>`,
    `<body><div id="app"></div><script type="module" src="${entry}"></script></body>`,
    '</html>',
    '',
  ].join('\n');
}

// Globs, not imports, so dev notices a board or labels file added or deleted while it runs.
const entryModule = (game: GameRules<unknown>, firstTurnTip: string | undefined, serving: boolean): string => {
  const board = JSON.stringify(`/${STEPPED_BOARD}`);
  const coverage = JSON.stringify(`/${STEPPED_COVERAGE}`);
  const preferences = JSON.stringify(`/${STEPPED_PREFERENCES}`);
  // Dev loads the board, and the preferences it reads, only when it mounts it, so its "Show state, not board" works while either cannot load; a build always mounts it.
  const mounted = serving
    ? [
        `const stateView = new URLSearchParams(location.search).get(${JSON.stringify(STATE_VIEW_PARAM)}) === ${JSON.stringify(STATE_VIEW)};`,
        `const boards = import.meta.glob(${board}, { import: 'default' });`,
        `const coverage = import.meta.glob(${coverage});`,
        `const board = stateView ? undefined : await boards[${board}]?.();`,
        `const covered = stateView ? undefined : await coverage[${coverage}]?.();`,
        `const declared = import.meta.glob(${preferences});`,
        `const preferences = stateView ? undefined : await declared[${preferences}]?.();`,
      ]
    : [
        `const board = import.meta.glob(${board}, { eager: true, import: 'default' })[${board}];`,
        `const covered = import.meta.glob(${coverage}, { eager: true })[${coverage}];`,
        `const preferences = import.meta.glob(${preferences}, { eager: true })[${preferences}];`,
      ];
  return [
    `import { mountTable } from ${JSON.stringify(toPosix(packageSourceFile('stepped/ui/frame.ts')))};`,
    ...mounted,
    `const labels = import.meta.glob(${JSON.stringify(`/${STEPPED_LABELS}`)}, { eager: true });`,
    `const playerStats = import.meta.glob(${JSON.stringify(`/${STEPPED_PLAYER_STATS}`)}, { eager: true, import: 'default' });`,
    `const playerDetails = import.meta.glob(${JSON.stringify(`/${STEPPED_PLAYER_DETAILS}`)}, { eager: true, import: 'default' });`,
    `mountTable('#app', { board, labels: labels[${JSON.stringify(`/${STEPPED_LABELS}`)}], coverage: covered, preferences, playerStats: playerStats[${JSON.stringify(`/${STEPPED_PLAYER_STATS}`)}], playerDetails: playerDetails[${JSON.stringify(`/${STEPPED_PLAYER_DETAILS}`)}]${game.waitingMarker === false ? ', marksWaiting: false' : ''}${firstTurnTip === undefined ? '' : `, firstTurnTip: ${JSON.stringify({ text: firstTurnTip, game: game.name })}`} });`,
    '',
  ].join('\n');
};

const rulesImport = (rulesPath: string): string => `import { game } from ${JSON.stringify(toPosix(join(rulesPath, 'index.ts')))};`;

// A lesson's rules, work and bot search run in a worker the build ships as a file of its own beside the page, so a host's script policy of 'self' lets it load.
const tutorialEntryModule = (rulesPath: string): string =>
  [
    rulesImport(rulesPath),
    `import { mountTutorial } from ${JSON.stringify(toPosix(packageSourceFile('stepped/ui/tutorial-page.ts')))};`,
    `import LessonWorker from ${JSON.stringify(`${LESSON_WORKER}?worker`)};`,
    'mountTutorial(game, () => new LessonWorker());',
    '',
  ].join('\n');

const lessonWorkerModule = (rulesPath: string): string =>
  [rulesImport(rulesPath), `import { serveLesson } from ${JSON.stringify(toPosix(packageSourceFile('stepped/ui/tutorial-worker.ts')))};`, 'serveLesson(game, self);', ''].join('\n');

const isLessonWorker = (id: string): boolean => id.split('?')[0] === LESSON_WORKER;

export const steppedTutorialHtml = (title: string): string => steppedPageHtml(`${title}: tutorial`, TUTORIAL_ENTRY);

// The pages a build ships: the table page, and the tutorial page when the game has a tutorial.
export function steppedPages(cwd: string, game: GameRules<unknown>): ReadonlyMap<string, string> {
  const pages = new Map([[join(cwd, steppedPageFile(game)), steppedPageHtml(game.name)]]);
  if (game.tutorial !== undefined) pages.set(join(cwd, STEPPED_TUTORIAL), steppedTutorialHtml(game.name));
  return pages;
}

// The page entries, generated so every game mounts its board and its tutorial the same way; each page is served as the HTML at its path.
function steppedPagePlugin(cwd: string, rulesPath: string, game: GameRules<unknown>, firstTurnTip: string | undefined): Plugin {
  const pages = steppedPages(cwd, game);
  let serving = false;
  return {
    name: 'boardsmith:stepped-page',
    enforce: 'pre',
    configResolved: (config) => {
      serving = config.command === 'serve';
    },
    resolveId: (id) => (id === ENTRY ? ENTRY_ID : id === TUTORIAL_ENTRY ? TUTORIAL_ENTRY_ID : pages.has(id) || isLessonWorker(id) ? id : undefined),
    load: (id) => {
      if (isLessonWorker(id)) return WORKER_IMPORT.test(id) ? undefined : lessonWorkerModule(rulesPath);
      return id === ENTRY_ID ? entryModule(game, firstTurnTip, serving) : id === TUTORIAL_ENTRY_ID ? tutorialEntryModule(rulesPath) : pages.get(id);
    },
  };
}

// Vite settings for a boardsmith/stepped game's pages, shared by build and dev so dev serves what a build ships; the tip is boardsmith.json's, checked and trimmed.
export async function steppedPageConfig(cwd: string, rulesPath: string, game: GameRules<unknown>, firstTurnTip: string | undefined): Promise<InlineConfig & { root: string }> {
  // Loaded only when a page is built: plugin-vue picks Vue's development or production compiler from NODE_ENV as it loads.
  const { default: vue } = await import('@vitejs/plugin-vue');
  return {
    root: cwd,
    configFile: false,
    plugins: [vue({ template: { compilerOptions: { comments: false } } }), steppedPagePlugin(cwd, rulesPath, game, firstTurnTip)],
    resolve: { dedupe: ['vue'] },
    // Every entry a board imports, so it shares the page's module state, such as the gear's settings, instead of a pre-bundled copy.
    optimizeDeps: { include: ['vue'], exclude: ['boardsmith/stepped', 'boardsmith/stepped/ui', 'boardsmith/ui', 'boardsmith/client'] },
    worker: { format: 'es', plugins: () => [steppedPagePlugin(cwd, rulesPath, game, firstTurnTip)] },
  };
}

export function strayPageProblem(cwd: string, game: GameRules<unknown>): string | undefined {
  const file = steppedPageFile(game);
  if (existsSync(join(cwd, file))) {
    return `This game is written with boardsmith/stepped, whose table page BoardSmith builds itself, so ${join(cwd, file)} would never be shown. Delete it, and put the game's board in ${STEPPED_BOARD}.`;
  }
  if (game.tutorial !== undefined && existsSync(join(cwd, STEPPED_TUTORIAL))) {
    return `This game is written with boardsmith/stepped, whose tutorial page BoardSmith builds itself, so ${join(cwd, STEPPED_TUTORIAL)} would never be shown. Delete it.`;
  }
  return undefined;
}
