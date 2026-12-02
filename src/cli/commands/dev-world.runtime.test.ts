import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { worldBudgets } from '../../world/index.js';
import { LocalWorldHost } from '../dev-host/world-host.js';
import type { WorldEvent } from '../dev-host/world-rules-worker.js';
import { openWorldStore } from '../dev-host/world-store.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { loadWorldRuntime } from './dev-world.js';
import { loadGameDefinition } from './game-runtime.js';
import { linkBoardsmith } from '../dev-host/rules-project.test-helper.js';

// The bundle runs the rules worker by path; this links these tests to it, loading nothing (#1415).
import.meta.glob('../dev-host/world-rules-worker.ts');

function worldProject(): { rulesPath: string; tempDir: string } {
  const dir = tempTree('bs-dev-world-runtime-');
  linkBoardsmith(dir);
  const rulesPath = join(dir, 'src', 'rules');
  mkdirSync(rulesPath, { recursive: true });
  writeFileSync(
    join(rulesPath, 'index.ts'),
    [
      "import { Game, Space } from 'boardsmith';",
      "import { worldAction } from 'boardsmith/world';",
      'class Yard extends Space {}',
      'class YardGame extends Game {',
      '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
      '    super(options);',
      '    this.registerElements([Yard]);',
      '  }',
      '}',
      'export const gameDefinition = {',
      '  gameClass: YardGame,',
      "  gameType: 'dev-world-runtime',",
      '  world: {',
      '    maxPlayers: 2,',
      "    actions: [worldAction('look').needs(() => ['yard']).execute(() => {}), worldAction('leave').needs(() => []).execute(() => {})],",
      "    vacate: 'leave',",
      "    view: () => ['yard'],",
      "    genesis: (game: YardGame) => ({ yard: game.create(Yard, 'yard') }),",
      '  },',
      '};',
    ].join('\n'),
  );
  const tempDir = join(dir, '.boardsmith');
  mkdirSync(tempDir, { recursive: true });
  return { rulesPath, tempDir };
}

// Bundled once here, at collection, where no test timeout applies; bundling is the slow part (#363).
const project = worldProject();
const runtime = await loadWorldRuntime(project.rulesPath, project.tempDir);
const definitionOnly = await loadGameDefinition(project.rulesPath, project.tempDir, 'monorepo', undefined);

function storePath(): string {
  return join(tempTree('bs-dev-world-store-'), 'world.db');
}

const closing: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

describe('loadWorldRuntime (#283)', () => {
  it('builds the world host into the same bundle as the rules, so a world runs on one engine', async () => {
    const frames: Array<{ clientId: string; message: { type: string; actions?: unknown } }> = [];
    runtime.worker.listen((event) => {
      const told = event as WorldEvent;
      if ('send' in told) frames.push({ clientId: told.send.clientId, message: JSON.parse(told.send.frame) });
    });
    await runtime.worker.call('open', { storePath: storePath(), port: 5173, worldName: 'Yard', budgets: worldBudgets(), pages: ['page-1'] });
    closing.push(async () => {
      await runtime.worker.call('close');
      await runtime.worker.close();
    });

    await runtime.worker.call('message', { clientId: 'page-1', message: { type: 'hello' } });

    const offers = frames.find((frame) => frame.message.type === 'world_offers');
    expect(offers, 'The bundled host answered a hello with no offers.').toBeDefined();
    expect((offers!.message.actions as Array<{ name: string }>).map((a) => a.name)).toEqual([
      'look',
    ]);
  });

  it("is needed: the CLI's own host refuses rules bundled on their own engine", () => {
    const budgets = worldBudgets();
    const store = openWorldStore(storePath(), budgets);
    closing.push(async () => store.close());

    expect(
      () =>
        new LocalWorldHost({
          definition: definitionOnly as unknown as ConstructorParameters<
            typeof LocalWorldHost
          >[0]['definition'],
          worldName: 'Yard',
          seed: 'world:dev-world-runtime',
          budgets,
          store,
          send: () => {},
          isOpen: () => true,
        }),
    ).toThrow(/different copy of the BoardSmith engine/);
  });
});
