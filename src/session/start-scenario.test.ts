import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, type GameOptions } from '../engine/index.js';
import { snapshotFlowState, snapshotTree } from '../engine/utils/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { refused, succeeded } from './op-result.test-helper.js';

class OpenerGame extends Game<OpenerGame, Player> {
  opener = 1;
  dealt = 'normal';
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({ root: actionStep({ actions: ['pass'], player: (ctx) => (ctx.game as OpenerGame).getPlayerOrThrow((ctx.game as OpenerGame).opener) }) });
  }
}

const def: GameDefinitionLike = {
  gameClass: OpenerGame,
  gameType: 'opener',
  minPlayers: 2,
  maxPlayers: 2,
  scenarios: {
    'Second seat opens': (game) => {
      const opener = game as OpenerGame;
      opener.opener = 2;
      opener.dealt = 'stacked';
    },
  },
};

const options = { playerCount: 2, seed: 's' };

describe('a start op can open from one of the game\'s named scenarios (#1988)', () => {
  it('builds the scenario\'s board before the flow opens, so the flow opens on it', async () => {
    const started = succeeded(await executeOp(def, options, null, null, { type: 'start' }, { scenario: 'Second seat opens' }));
    expect(snapshotFlowState(started.snapshot)?.currentPlayer).toBe(2);
    expect(snapshotTree(started.snapshot).attributes.dealt).toBe('stacked');
  });

  it('without one, the game opens as it always does', async () => {
    const started = succeeded(await executeOp(def, options, null, null, { type: 'start' }));
    expect(snapshotFlowState(started.snapshot)?.currentPlayer).toBe(1);
  });

  it('refuses a name the game does not declare, naming the ones it does', async () => {
    const result = refused(await executeOp(def, options, null, null, { type: 'start' }, { scenario: 'toString' }));
    expect(result.error).toContain('"toString"');
    expect(result.error).toContain('Second seat opens');
  });

  it('refuses a scenario together with a saved position, which already fixes the board', async () => {
    const saved = succeeded(await executeOp(def, options, null, null, { type: 'start' }));
    const result = refused(
      await executeOp(def, options, null, null, { type: 'start' }, { scenario: 'Second seat opens', seedSnapshot: saved.snapshot }),
    );
    expect(result.error).toMatch(/saved position/);
  });

  it('refuses a scenario in tutorial mode, whose own setup places the board', async () => {
    const tutorialDef: GameDefinitionLike = { ...def, tutorial: { learnerSeat: 1, steps: [{ id: 'pass', gate: { action: 'pass' } }] }, bot: {} };
    const result = refused(
      await executeOp(tutorialDef, options, null, null, { type: 'start', tutorial: true }, { scenario: 'Second seat opens' }),
    );
    expect(result.error).toMatch(/tutorial/);
  });
});
