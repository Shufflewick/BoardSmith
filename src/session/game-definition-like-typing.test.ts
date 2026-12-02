import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, loop, type GameOptions } from '../engine/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import type { GameDefinition } from './types.js';

class PlainGame extends Game<PlainGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        maxIterations: 100,
        do: actionStep({
          actions: ['pass'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
        }),
      }),
    });
  }
}

class NarrowOptionsGame extends Game<NarrowOptionsGame, Player> {
  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        maxIterations: 100,
        do: actionStep({
          actions: ['pass'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
        }),
      }),
    });
  }
}

// No cast: these compile only once `gameClass` is typed for real game classes.
const plainDef: GameDefinitionLike = {
  gameClass: PlainGame,
  gameType: 'plain',
  minPlayers: 1,
  maxPlayers: 1,
};

const narrowDef: GameDefinitionLike = {
  gameClass: NarrowOptionsGame,
  gameType: 'narrow',
  minPlayers: 1,
  maxPlayers: 1,
};

const fullDef: GameDefinition = {
  gameClass: PlainGame,
  gameType: 'plain-full',
  minPlayers: 1,
  maxPlayers: 1,
};
const asLike: GameDefinitionLike = fullDef;

describe('GameDefinitionLike.gameClass accepts a real game class (#138)', () => {
  it('runs an op from a definition built with no cast', async () => {
    const result = await executeOp(plainDef, { playerCount: 1, seed: 'plain' }, null, null, {
      type: 'start',
    });
    expect(result.success).toBe(true);
  });

  it('accepts a game class that names only the options it reads', async () => {
    const result = await executeOp(narrowDef, { playerCount: 1, seed: 'narrow' }, null, null, {
      type: 'start',
    });
    expect(result.success).toBe(true);
  });

  it('accepts a full GameDefinition where a GameDefinitionLike is expected', async () => {
    const result = await executeOp(asLike, { playerCount: 1, seed: 'full' }, null, null, {
      type: 'start',
    });
    expect(result.success).toBe(true);
  });
});
