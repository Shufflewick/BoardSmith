import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { InlineConfig, Plugin } from 'vite';
import { packageSourceFile, toPosix } from '../commands/game-runtime.js';
import { escapeHtml } from './project-scaffold.js';
import { WORLD_ENTRY_HTML } from './world-entry.js';
import type { GameRules } from '../../next/index.js';

// Where a boardsmith/next game keeps its board, if it has one; the page shows the action panel either way.
export const NEXT_BOARD = 'src/ui/Board.vue';

const ENTRY = '/@boardsmith/next-page.ts';
const ENTRY_ID = '\0boardsmith-next-page';


// The file a build ships the page as: the platform loads a world's page from world.html and a table's from index.html.
export function nextPageFile(game: GameRules<unknown>): string {
  return game.world === true ? WORLD_ENTRY_HTML : 'index.html';
}

// The table page's HTML: the one a build ships and dev serves in each seat's frame.
export function nextPageHtml(title: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title></head>`,
    `<body><div id="app"></div><script type="module" src="${ENTRY}"></script></body>`,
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

// The page entry, generated so every game mounts its board the same way; `page` is served as the HTML at that path.
function nextPagePlugin(cwd: string, page: { path: string; title: string }): Plugin {
  return {
    name: 'boardsmith:next-page',
    enforce: 'pre',
    resolveId: (id) => (id === ENTRY ? ENTRY_ID : id === page.path ? page.path : undefined),
    load: (id) => (id === ENTRY_ID ? entryModule(cwd) : id === page.path ? nextPageHtml(page.title) : undefined),
  };
}

// Vite settings for a boardsmith/next game's page, shared by build and dev so dev serves what a build ships.
export async function nextPageConfig(cwd: string, game: GameRules<unknown>): Promise<InlineConfig & { root: string }> {
  // Loaded only when a page is built: plugin-vue picks Vue's development or production compiler from NODE_ENV as it loads.
  const { default: vue } = await import('@vitejs/plugin-vue');
  return {
    root: cwd,
    configFile: false,
    plugins: [vue({ template: { compilerOptions: { comments: false } } }), nextPagePlugin(cwd, { path: join(cwd, nextPageFile(game)), title: game.name })],
    resolve: { dedupe: ['vue'] },
  };
}

export function strayPageProblem(cwd: string, game: GameRules<unknown>): string | undefined {
  const file = nextPageFile(game);
  if (!existsSync(join(cwd, file))) return undefined;
  return `This game is written with boardsmith/next, whose table page BoardSmith builds itself, so ${join(cwd, file)} would never be shown. Delete it, and put the game's board in ${NEXT_BOARD}.`;
}
