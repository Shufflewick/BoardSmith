import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { withFixtureWorld } from './fixture-world.test-helper.js';
import { WORLD_IFRAME_PATH } from './dev-world.js';
import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';
import { requestStop } from '../lib/process-tree.js';

// Links to the rules worker run by path (#1415); not in the helper, which the harness loads under tsx.
import.meta.glob('../dev-host/world-rules-worker.ts');

// Bundling the rules and starting Vite is the slow part. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

const RULES = `import { Game, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Yard extends Space<YardGame> {}

export class YardGame extends Game<YardGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Yard]);
  }
}

export const gameDefinition: GameDefinition = {
  gameClass: YardGame,
  gameType: 'fixture-yard',
  displayName: 'Fixture Yard',
  world: {
    maxPlayers: 2,
    genesis: (game) => ({ yard: (game as YardGame).create(Yard, 'yard') as GameElement }),
    view: () => ['yard'],
    actions: [
      worldAction<YardGame>('look').needs(() => ['yard']).execute(() => {}),
      worldAction<YardGame>('leave').needs(() => []).execute(() => {}),
    ],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'YardBoard',
  setup() {
    return () => h('div', { class: 'yard-board' }, 'the yard');
  },
});
`;

describe('withFixtureWorld (#357)', () => {
  it('serves a fixture world through the real world dev host, then stops it and removes the project', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let seen: { fixture: string; status: number; answer: string } | undefined;
    try {
      seen = await withFixtureWorld(
        {
          slug: 'fixture-yard',
          displayName: 'Fixture Yard',
          gameClass: 'YardGame',
          rules: RULES,
          boardFile: 'YardBoard',
          board: BOARD,
        },
        async ({ hostUrl, fixture }) => {
          expect(realpathSync(join(fixture, 'node_modules', 'vue'))).toBe(
            realpathSync(join(INSTALLED_MODULES, 'vue')),
          );
          const surface = await (await fetch(new URL(WORLD_IFRAME_PATH, hostUrl))).text();
          const entry = [...surface.matchAll(/<script type="module" src="([^"]+)"/g)].at(-1)?.[1];
          expect(entry, `the world surface has no module script:\n${surface}`).toBeDefined();
          const module = await (await fetch(new URL(entry!, hostUrl))).text();
          // The module imports a pre-bundled dependency, so the optimiser is running when the host stops.
          expect(module).toContain('/node_modules/.vite/deps/');
          const response = await fetch(new URL('/nothing-is-here', hostUrl));
          return { fixture, status: response.status, answer: await response.text() };
        },
      );
    } finally {
      log.mockRestore();
    }
    expect(seen?.status).toBe(404);
    expect(seen?.answer).toContain(`This is a persistent-world run. The world's own surface is ${WORLD_IFRAME_PATH}`);
    expect(existsSync(seen!.fixture), 'the fixture outlived its host').toBe(false);
  });

  it('stops the host and removes the project when its process is sent SIGTERM (#922)', async () => {
    const serveUntilStopped = `
const { withFixtureWorld } = await import(${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src/cli/commands/fixture-world.test-helper.ts')).href)});
await withFixtureWorld(${JSON.stringify({ slug: 'fixture-yard', displayName: 'Fixture Yard', gameClass: 'YardGame', rules: RULES, boardFile: 'YardBoard', board: BOARD })}, async ({ hostUrl, fixture }) => {
  console.log('SERVING ' + hostUrl + ' ' + fixture);
  await new Promise(() => {});
});
`;
    // The IPC channel carries the stop on Windows, where a signal from another process ends the fixture before its handler.
    const run = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', serveUntilStopped], { cwd: REPO_ROOT, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    onTestFinished(() => {
      if (run.exitCode === null && run.signalCode === null) process.kill(run.pid!, 'SIGTERM');
    });
    let output = '';
    run.stderr!.on('data', (chunk) => (output += chunk));
    const [hostUrl, fixture] = await new Promise<string[]>((resolve, reject) => {
      run.stdout!.on('data', (chunk) => {
        output += chunk;
        const serving = /SERVING (\S+) (\S+)/.exec(output);
        if (serving) resolve([serving[1], serving[2]]);
      });
      run.on('exit', () => reject(new Error(`the fixture process stopped before it served:\n${output}`)));
    });

    const exited = once(run, 'exit');
    requestStop(run, 'SIGTERM');
    await exited;

    await expect(fetch(hostUrl), 'the host outlived its process').rejects.toThrow();
    expect(existsSync(fixture), `the fixture outlived its process:\n${output}`).toBe(false);
  });
});
