import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { InlineConfig, Plugin } from 'vite';
import { packageSourceFile } from '../commands/game-runtime.js';
import { toPosix } from './posix-path.js';
import { escapeHtml } from './project-scaffold.js';
import { WORLD_ENTRY_HTML } from './world-entry.js';
import type { GameRules } from '../../next/index.js';

// Where a boardsmith/next game keeps its board, if it has one; the page shows the action panel either way.
export const NEXT_BOARD = 'src/ui/Board.vue';

const ENTRY = '/@boardsmith/next-page.ts';
const ENTRY_ID = '\0boardsmith-next-page';
const TUTORIAL_ENTRY = '/@boardsmith/next-tutorial.ts';
const TUTORIAL_ENTRY_ID = '\0boardsmith-next-tutorial';

// The page that plays a game's tutorial in the browser, beside the table page it frames; only a game with a tutorial has one.
export const NEXT_TUTORIAL = 'tutorial.html';


// The file a build ships the page as: the platform loads a world's page from world.html and a table's from index.html.
export function nextPageFile(game: GameRules<unknown>): string {
  return game.world === true ? WORLD_ENTRY_HTML : 'index.html';
}

// The table page's HTML, or with the tutorial's entry the tutorial page's: the one a build ships and dev serves.
export function nextPageHtml(title: string, entry: string = ENTRY): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title></head>`,
    `<body><div id="app"></div><script type="module" src="${entry}"></script></body>`,
    '</html>',
    '',
  ].join('\n');
}

function entryModule(cwd: string): string {
  const board = join(cwd, NEXT_BOARD);
  const hasBoard = existsSync(board);
  return [
    `import { mountTable } from ${JSON.stringify(toPosix(packageSourceFile('next/ui/frame.ts')))};`,
    ...(hasBoard ? [`import board from ${JSON.stringify(toPosix(board))};`] : []),
    `mountTable('#app'${hasBoard ? ', { board }' : ''});`,
    '',
  ].join('\n');
}

// The rules run in the tutorial page itself: a tutorial has no bot to search, so it needs no worker.
const tutorialEntryModule = (rulesPath: string): string =>
  [
    `import { game } from ${JSON.stringify(toPosix(join(rulesPath, 'index.ts')))};`,
    `import { mountTutorial } from ${JSON.stringify(toPosix(packageSourceFile('next/ui/tutorial-page.ts')))};`,
    'mountTutorial(game);',
    '',
  ].join('\n');

export const nextTutorialHtml = (title: string): string => nextPageHtml(`${title}: tutorial`, TUTORIAL_ENTRY);

// The pages a build ships: the table page, and the tutorial page when the game has a tutorial.
export function nextPages(cwd: string, game: GameRules<unknown>): ReadonlyMap<string, string> {
  const pages = new Map([[join(cwd, nextPageFile(game)), nextPageHtml(game.name)]]);
  if (game.tutorial !== undefined) pages.set(join(cwd, NEXT_TUTORIAL), nextTutorialHtml(game.name));
  return pages;
}

// The page entries, generated so every game mounts its board and its tutorial the same way; each page is served as the HTML at its path.
function nextPagePlugin(cwd: string, rulesPath: string, game: GameRules<unknown>): Plugin {
  const pages = nextPages(cwd, game);
  return {
    name: 'boardsmith:next-page',
    enforce: 'pre',
    resolveId: (id) => (id === ENTRY ? ENTRY_ID : id === TUTORIAL_ENTRY ? TUTORIAL_ENTRY_ID : pages.has(id) ? id : undefined),
    load: (id) => (id === ENTRY_ID ? entryModule(cwd) : id === TUTORIAL_ENTRY_ID ? tutorialEntryModule(rulesPath) : pages.get(id)),
  };
}

// Vite settings for a boardsmith/next game's pages, shared by build and dev so dev serves what a build ships.
export async function nextPageConfig(cwd: string, rulesPath: string, game: GameRules<unknown>): Promise<InlineConfig & { root: string }> {
  // Loaded only when a page is built: plugin-vue picks Vue's development or production compiler from NODE_ENV as it loads.
  const { default: vue } = await import('@vitejs/plugin-vue');
  return {
    root: cwd,
    configFile: false,
    plugins: [vue({ template: { compilerOptions: { comments: false } } }), nextPagePlugin(cwd, rulesPath, game)],
    resolve: { dedupe: ['vue'] },
  };
}

export function strayPageProblem(cwd: string, game: GameRules<unknown>): string | undefined {
  const file = nextPageFile(game);
  if (existsSync(join(cwd, file))) {
    return `This game is written with boardsmith/next, whose table page BoardSmith builds itself, so ${join(cwd, file)} would never be shown. Delete it, and put the game's board in ${NEXT_BOARD}.`;
  }
  if (game.tutorial !== undefined && existsSync(join(cwd, NEXT_TUTORIAL))) {
    return `This game is written with boardsmith/next, whose tutorial page BoardSmith builds itself, so ${join(cwd, NEXT_TUTORIAL)} would never be shown. Delete it.`;
  }
  return undefined;
}
