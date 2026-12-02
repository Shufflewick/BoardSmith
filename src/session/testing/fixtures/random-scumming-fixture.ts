import {
  Game,
  Player,
  Action,
  sequence,
  actionStep,
  simultaneousActionStep,
  loop,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class ScumGame extends Game<ScumGame, Player> {
  moves = 0;
  noted = false;
  lastRoll = 0;
  scouted = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('move').execute((_args, ctx) => {
        (ctx.game as ScumGame).moves += 1;
        return { success: true };
      }),
    );

    this.registerAction(
      Action.create('note').execute((_args, ctx) => {
        (ctx.game as ScumGame).noted = true;
        return { success: true };
      }),
    );

    this.registerAction(
      Action.create('gamble').execute((_args, ctx) => {
        const game = ctx.game as ScumGame;
        game.lastRoll = Math.floor(game.random() * 1_000_000) + 1;
        return { success: true };
      }),
    );

    this.registerAction(
      Action.create('scout').execute((_args, ctx) => {
        const game = ctx.game as ScumGame;
        game.random();
        game.scouted += 1;
        return { success: true };
      }),
    );

    this.setFlow({
      root: loop({
        maxIterations: 1000,
        while: (ctx) => !ctx.game.isFinished(),
        do: sequence(
          actionStep({
            actions: ['move', 'note', 'gamble', 'scout'],
            player: (ctx) => ctx.game.getPlayer(1)!,
            repeatUntil: () => false,
          }),
        ),
      }),
    });
  }
}

class SimulScumGame extends Game<SimulScumGame, Player> {
  lastRoll = 0;
  notes = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('note').execute((_args, ctx) => {
        (ctx.game as SimulScumGame).notes += 1;
        return { success: true };
      }),
    );

    this.registerAction(
      Action.create('gamble').execute((_args, ctx) => {
        const game = ctx.game as SimulScumGame;
        game.lastRoll = Math.floor(game.random() * 1_000_000) + 1;
        return { success: true };
      }),
    );

    this.setFlow({
      root: simultaneousActionStep({
        name: 'orders',
        players: () => this.players,
        actions: ['note', 'gamble'],
        // Never done, so the step stays open and both seats keep acting into one frame.
        playerDone: () => false,
        allDone: () => false,
      }),
    });
  }
}

// Draws in its constructor, which catches a randomness ban that only starts after construction returns.
class ConstructorDrawGame extends Game<ConstructorDrawGame, Player> {
  setupRoll = 0;

  constructor(options: GameOptions) {
    super(options);

    this.setupRoll = Math.floor(this.random() * 1_000_000) + 1;

    this.registerAction(
      Action.create('note').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        maxIterations: 1000,
        while: (ctx) => !ctx.game.isFinished(),
        do: sequence(
          actionStep({
            actions: ['note'],
            player: (ctx) => ctx.game.getPlayer(1)!,
            repeatUntil: () => false,
          }),
        ),
      }),
    });
  }
}

export { ScumGame, SimulScumGame, ConstructorDrawGame };

export const fencedScumDefinition: GameDefinitionLike = {
  gameClass: ScumGame,
  gameType: 'scum-fenced',
  minPlayers: 1,
  maxPlayers: 1,
  undo: { fenceRandomRewind: true },
};

// The unfenced control, so a test fails if the fence ever stops firing.
export const unfencedScumDefinition: GameDefinitionLike = {
  gameClass: ScumGame,
  gameType: 'scum-unfenced',
  minPlayers: 1,
  maxPlayers: 1,
};

// The window cannot reach the undo target, so the fence must refuse rather than guess.
export const fencedPrunedScumDefinition: GameDefinitionLike = {
  gameClass: ScumGame,
  gameType: 'scum-fenced-pruned',
  minPlayers: 1,
  maxPlayers: 1,
  undo: { fenceRandomRewind: true },
  checkpoints: { max: 1 },
};

export const fencedSimulScumDefinition: GameDefinitionLike = {
  gameClass: SimulScumGame,
  gameType: 'scum-simul-fenced',
  minPlayers: 2,
  maxPlayers: 2,
  undo: { fenceRandomRewind: true },
};

export const constructorDrawDefinition: GameDefinitionLike = {
  gameClass: ConstructorDrawGame,
  gameType: 'scum-constructor-draw',
  minPlayers: 1,
  maxPlayers: 1,
};

export const fencedUncheckpointedScumDefinition: GameDefinitionLike = {
  gameClass: ScumGame,
  gameType: 'scum-fenced-uncheckpointed',
  minPlayers: 1,
  maxPlayers: 1,
  undo: { fenceRandomRewind: true },
  checkpoints: { enabled: false },
};

export const uncheckpointedScumDefinition: GameDefinitionLike = {
  gameClass: ScumGame,
  gameType: 'scum-uncheckpointed',
  minPlayers: 1,
  maxPlayers: 1,
  checkpoints: { enabled: false },
};
