import { describe, it, expect, vi, afterEach } from 'vitest';
import { Game, Player, Action, actionStep, type GameOptions } from '../engine/index.js';
import { createSeatSnapshot, snapshotTree } from '../engine/utils/index.js';
import { applyDeterminization } from './determinization.js';

const devMode = vi.hoisted(() => ({ override: null as boolean | null }));
vi.mock('../utils/dev.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/dev.js')>();
  return { ...actual, isDevMode: () => devMode.override ?? actual.isDevMode() };
});

afterEach(() => {
  devMode.override = null;
});

class Keeper extends Player<SafeGame, Keeper> {
  static override visibleAttributes: string[] = [];
  code = 0;
}

class SafeGame extends Game<SafeGame, Keeper> {
  static override PlayerClass = Keeper;

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<SafeGame>('dial')
        .chooseFrom('code', {
          choices: (ctx) => {
            const keeper = ctx.game.getPlayer(2)!;
            return keeper.isAttributeRedacted('code') ? [] : [keeper.code];
          },
        })
        .execute(() => ({ success: true })),
    );
    this.setFlow({ root: actionStep({ actions: ['dial'], player: (ctx) => ctx.game.getPlayer(1)! }) });
  }
}

describe('determinization and reused choices (#631)', () => {
  it('a pick asked before the sampler ran offers the sampled value after it', () => {
    devMode.override = false;
    const game = new SafeGame({ playerCount: 2, seed: 'bs631' });
    game.getPlayer(2)!.code = 7;
    game.startFlow();

    const snapshot = createSeatSnapshot(game, 'safe', undefined, { forSeat: 1, reseed: 'sandbox' });
    const sandbox = new SafeGame(snapshot.gameOptions as GameOptions);
    sandbox.loadSerializedState(snapshotTree(snapshot));
    sandbox.restoreFlowState(snapshot.flowState!, snapshot.hiddenIdRemap);
    const codes = () =>
      sandbox.getActionExecutor().getChoices(sandbox.getAction('dial')!.selections[0], sandbox.getPlayer(1)!, {}, 'dial').map((c) => c.value);
    expect(codes()).toEqual([]);

    applyDeterminization(sandbox, 1, (world) => {
      (world.getPlayer(2) as Keeper).code = 3;
    }, () => 0.5);
    expect(codes()).toEqual([3]);
  });
});
