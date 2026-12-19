import { existsSync } from 'node:fs';
import { join } from 'node:path';
import vue from '@vitejs/plugin-vue';
import type { InlineConfig, Plugin } from 'vite';
import { packageSourceFile, toPosix } from '../commands/game-runtime.js';

/** Where a boardsmith/next game keeps its board, if it has one; the page shows the action panel either way. */
export const NEXT_BOARD = 'src/ui/Board.vue';

const ENTRY = '/@boardsmith/next-page.ts';
const ENTRY_ID = '\0boardsmith-next-page';

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** The table page's HTML: the one a build ships and dev serves in each seat's frame. */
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

/** The page entry, generated so every game mounts its board the same way; `page` is served as the HTML at that path. */
function nextPagePlugin(cwd: string, page: { path: string; title: string }): Plugin {
  return {
    name: 'boardsmith:next-page',
    enforce: 'pre',
    resolveId: (id) => (id === ENTRY ? ENTRY_ID : id === page.path ? page.path : undefined),
    load: (id) => (id === ENTRY_ID ? entryModule(cwd) : id === page.path ? nextPageHtml(page.title) : undefined),
  };
}

/** Vite settings for a boardsmith/next game's page, shared by build and dev so dev serves what a build ships. */
export function nextPageConfig(cwd: string, title: string): InlineConfig & { root: string } {
  return {
    root: cwd,
    configFile: false,
    plugins: [vue({ template: { compilerOptions: { comments: false } } }), nextPagePlugin(cwd, { path: join(cwd, 'index.html'), title })],
    resolve: { dedupe: ['vue'] },
  };
}

/** A boardsmith/next game's page is built from its board, so an index.html of its own would never be shown. */
export function strayPageProblem(cwd: string): string | undefined {
  if (!existsSync(join(cwd, 'index.html'))) return undefined;
  return `This game is written with boardsmith/next, whose table page BoardSmith builds itself, so ${join(cwd, 'index.html')} would never be shown. Delete it, and put the game's board in ${NEXT_BOARD}.`;
}
