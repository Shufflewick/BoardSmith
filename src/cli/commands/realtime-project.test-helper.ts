import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import shoveSource from '../../realtime/shove.test-helper.ts?raw';

export const SHOVE_RULES = shoveSource
  .replace("from './index.js'", "from '@boardsmith/engine/realtime'")
  .replace('export const shove:', 'export const realtimeGame:');

if (!SHOVE_RULES.includes('export const realtimeGame:') || !SHOVE_RULES.includes("from '@boardsmith/engine/realtime'")) {
  throw new Error('realtime-project.test-helper could not turn shove.test-helper.ts into a rules entry: its import or export line changed.');
}

const UI = `import { h } from 'vue';
import { defineUi, type RealtimeBoardProps } from '@boardsmith/engine/ui';
import type { realtimeGame, ShoveState } from '../rules/index';

export default defineUi<typeof realtimeGame>({
  board: ({ view }: RealtimeBoardProps<ShoveState>) => h('canvas', { 'data-pawns': view.current.pawns.length }),
  controls: [{ name: 'push', label: 'Push', keys: ['Space'] }],
  input: (active) => (active.includes('push') ? { push: true } : null),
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
    'src/ui/index.ts': UI,
    'src/rules/index.ts': rules,
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  linkGameModules(dir);
  return dir;
}
