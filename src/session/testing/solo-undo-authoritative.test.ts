import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import {
  Game,
  Player,
  Action,
  sequence,
  actionStep,
  type GameOptions,
} from '../../engine/index.js';
import type { GameDefinitionLike, Op } from '../stateless-ops.js';
import { succeeded } from '../op-result.test-helper.js';
import { snapshotTree, type GameStateSnapshot } from '../../engine/utils/index.js';

class SoloWipeGame extends Game<SoloWipeGame, Player> {
  score = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(Action.create('pass').execute(() => {
      this.score += 1;
      return { success: true };
    }));
    this.registerAction(Action.create('act').execute(() => {
      this.score += 10;
      return { success: true };
    }));

    const p1 = (ctx: { game: Game }) => ctx.game.getPlayer(1)!;

    this.setFlow({
      root: sequence(
        // turnScope 'restart' makes each same-seat step its own turn; Polyhedral Potions means the opposite
        actionStep({ actions: ['pass'], player: p1, turnScope: 'restart' }),
        actionStep({ actions: ['pass'], player: p1, turnScope: 'restart' }),
        // No maxMoves and repeatUntil never true: the open-ended step whose undo once wiped the whole game
        actionStep({ actions: ['act'], player: p1, repeatUntil: () => false, turnScope: 'restart' }),
      ),
    });
  }
}

const soloWipeFixtureDefinition: GameDefinitionLike = {
  gameClass: SoloWipeGame,
  gameType: 'solo-wipe',
  minPlayers: 1,
  maxPlayers: 1,
};

const gameOptions = { playerCount: 1, seed: 't' };

function scoreOf(snapshot: GameStateSnapshot): unknown {
  return snapshotTree(snapshot).attributes.score;
}

describe('UNDO-03 solo-wipe regression', () => {
  it('one undo removes exactly the pending act move -- the two prior pass turns survive', async () => {
    const session = createHeadlessSession(soloWipeFixtureDefinition, gameOptions);
    await session.start();

    expect((await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} })).success).toBe(true);
    expect((await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} })).success).toBe(true);

    const act = succeeded(await session.send(1, { type: 'action', actionName: 'act', player: 1, args: {} }));
    expect(act.success).toBe(true);
    expect(scoreOf(act.snapshot)).toBe(12);

    const undo = succeeded(await session.send(1, { type: 'undo', player: 1 }));
    expect(undo.success).toBe(true);

    expect(scoreOf(undo.snapshot)).toBe(2);

    const debugState = (await session.send(1, { type: 'debugFlowState', player: 1 })) as unknown as {
      success: boolean;
      snapshot: { actionHistory?: unknown[] };
    };
    expect(debugState.success).toBe(true);
  });

  it('undo is incremental and repeatable -- a second act-then-undo cycle never approaches an empty history', async () => {
    const session = createHeadlessSession(soloWipeFixtureDefinition, gameOptions);
    await session.start();

    await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });

    await session.send(1, { type: 'action', actionName: 'act', player: 1, args: {} });
    const undo1 = succeeded(await session.send(1, { type: 'undo', player: 1 }));
    expect(undo1.success).toBe(true);
    expect(scoreOf(undo1.snapshot)).toBe(2);

    await session.send(1, { type: 'action', actionName: 'act', player: 1, args: {} });
    const undo2 = succeeded(await session.send(1, { type: 'undo', player: 1 }));
    expect(undo2.success).toBe(true);
    expect(scoreOf(undo2.snapshot)).toBe(2);
  });

  it('two undos in a row (no intervening action) never wipes the game -- the second is safely refused', async () => {
    const session = createHeadlessSession(soloWipeFixtureDefinition, gameOptions);
    await session.start();

    await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    await session.send(1, { type: 'action', actionName: 'act', player: 1, args: {} });

    const undo1 = succeeded(await session.send(1, { type: 'undo', player: 1 }));
    expect(undo1.success).toBe(true);
    expect(scoreOf(undo1.snapshot)).toBe(2);

    const undo2 = await session.send(1, { type: 'undo', player: 1 });
    expect(undo2.success).toBe(false);
  });
});
