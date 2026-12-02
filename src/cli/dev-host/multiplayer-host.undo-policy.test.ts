import { beforeEach, describe, expect, it } from 'vitest';

import { openTable, tableProject } from './table-host.test-helper.js';
import { createDevHostClientMemory } from './test-client-memory.js';

const clients = createDevHostClientMemory();
beforeEach(() => clients.reset());

function rulesSource(policy: string): string {
  return [
    "import { Action, Game, Player, actionStep, type GameOptions } from 'boardsmith';",
    'export class PolicyGame extends Game<PolicyGame, Player> {',
    '  moves = 0;',
    '  lastRoll = 0;',
    '  constructor(options: GameOptions) {',
    '    super(options);',
    "    this.registerAction(Action.create('move').execute(() => { this.moves += 1; }));",
    "    this.registerAction(Action.create('roll').execute(() => { this.lastRoll = this.random(); }));",
    '    this.setFlow({',
    "      root: actionStep({ actions: ['move', 'roll'], player: (ctx) => ctx.game.getPlayer(1)!, repeatUntil: () => false }),",
    '    });',
    '  }',
    '}',
    'export const gameDefinition = {',
    '  gameClass: PolicyGame,',
    "  gameType: 'undo-policy-game',",
    '  minPlayers: 1,',
    '  maxPlayers: 1,',
    `  ${policy}`,
    '};',
  ].join('\n');
}

async function openPolicyTable(policy: string) {
  const runtime = await tableProject('bs-table-undo-policy-', rulesSource(policy)).load();
  const table = await openTable(runtime, clients, { makeSeed: () => 'undo-policy' });
  return { ...table, runtime, undo: () => table.ask('undo', {}) };
}

async function expectUndoRefused(table: Awaited<ReturnType<typeof openPolicyTable>>, reason: RegExp) {
  const undo = await table.undo();
  expect(undo?.success).toBe(false);
  expect(undo?.error).toMatch(reason);
}

const FENCED = 'undo: { fenceRandomRewind: true },';
const NO_CHECKPOINTS = 'checkpoints: { enabled: false },';

describe('#361: the table dev host enforces the game definition', () => {
  it("refuses an undo across a random draw when the game's undo policy fences it", async () => {
    const table = await openPolicyTable(FENCED);
    expect((await table.act('roll'))?.success).toBe(true);

    await expectUndoRefused(table, /a random draw was consumed since the point being restored/);
  }, 30_000);

  it('still allows an undo the fence does not cover, so the policy and not undo itself is what refused', async () => {
    const table = await openPolicyTable(FENCED);
    expect((await table.act('move'))?.success).toBe(true);
    expect((await table.undo())?.success).toBe(true);
  }, 30_000);

  it('captures no checkpoints when the game turns them off, so there is nothing to undo to', async () => {
    const table = await openPolicyTable(NO_CHECKPOINTS);
    expect((await table.act('move'))?.success).toBe(true);

    await expectUndoRefused(table, /Cannot undo to the start of this turn/);
  }, 30_000);

  it('keeps enforcing the policy after the rules are reloaded', async () => {
    const table = await openPolicyTable(FENCED);
    expect((await table.act('move'))?.success).toBe(true);

    const outcome = await table.host.reloadRules(table.runtime.rules);
    expect(outcome?.kind).toBe('restored');

    expect((await table.act('roll'))?.success).toBe(true);
    await expectUndoRefused(table, /a random draw was consumed since the point being restored/);
  }, 30_000);
});
