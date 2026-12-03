import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import shoveSource from '../../realtime/shove.test-helper.ts?raw';

/** The shove test game as a project's rules entry exports it, for a test to change before writing. */
export const SHOVE_RULES = shoveSource
  .replace("from './index.js'", "from 'boardsmith/realtime'")
  .replace('export const shove:', 'export const realtimeGame:');

if (!SHOVE_RULES.includes('export const realtimeGame:') || !SHOVE_RULES.includes("from 'boardsmith/realtime'")) {
  throw new Error('realtime-project.test-helper could not turn shove.test-helper.ts into a rules entry: its import or export line changed.');
}

const PAGE = `import { startRealtime } from 'boardsmith/realtime';
import { realtimeGame } from '../rules/index';

const board = document.querySelector('canvas')!;
startRealtime({
  game: realtimeGame,
  readInput: () => null,
  draw: ({ current }) => {
    board.dataset.pawns = String(current.pawns.length);
  },
  stopped: (error) => {
    board.title = error.message;
  },
});
`;

const TSCONFIG = {
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'bundler',
    lib: ['ES2022', 'DOM', 'DOM.Iterable'],
    types: ['vite/client'],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
  },
  include: ['src/**/*'],
};

/**
 * A minimal real-time game project: shove as its rules entry's realtimeGame, and an index.html whose page imports
 * that same export. `rules` replaces the rules entry, as a test of a broken game does.
 */
export function realtimeProject(rules = SHOVE_RULES): string {
  const dir = tempTree('bs-realtime-project-');
  const files: Record<string, string> = {
    'boardsmith.json': JSON.stringify({
      name: 'shove',
      displayName: 'Shove',
      description: 'Push the other pawns off the gem.',
      backend: 'realtime',
      audience: 'casual',
      tags: [],
      playtime: { min: 5, max: 10 },
      cooperative: false,
    }),
    'package.json': JSON.stringify({ name: 'shove', version: '1.0.0', type: 'module', private: true }),
    'tsconfig.json': JSON.stringify(TSCONFIG),
    'index.html': '<!DOCTYPE html>\n<html><body><canvas></canvas><script type="module" src="/src/ui/main.ts"></script></body></html>\n',
    'src/ui/main.ts': PAGE,
    'src/rules/index.ts': rules,
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  linkGameModules(dir);
  return dir;
}
