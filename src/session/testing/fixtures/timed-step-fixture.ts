import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  simultaneousActionStep,
  type FlowNode,
  type GameOptions,
  type StepTiming,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';
import type { BotStrategy } from '../../../bot/types.js';

type Shape = 'simultaneous' | 'sequential';

function roundStep(shape: Shape, timed: StepTiming<DeployGame> | false, actions: string[]): FlowNode<DeployGame> {
  const mark = timed === false ? {} : { timed };
  if (shape === 'sequential') {
    return eachPlayer<DeployGame>({ do: actionStep<DeployGame>({ name: 'turn', actions, ...mark }) });
  }
  return simultaneousActionStep<DeployGame>({
    name: 'deploy',
    actions,
    playerDone: (ctx, player) => ctx.game.committed.includes(player.seat),
    allDone: (ctx) => {
      if (ctx.game.committed.length < 2) return false;
      ctx.game.committed = [];
      return true;
    },
    ...mark,
  });
}

export class DeployGame extends Game<DeployGame, Player> {
  commits = 0;
  committed: number[] = [];

  constructor(options: GameOptions, timed: StepTiming<DeployGame> | false = false, shape: Shape = 'simultaneous', actions = ['commit']) {
    super(options);
    this.registerAction(
      Action.create('commit').execute((_args, ctx) => {
        const game = ctx.game as DeployGame;
        game.commits += 1;
        game.committed = [...game.committed, ctx.player.seat];
        return { success: true };
      }),
    );
    this.setFlow({
      root: loop({ name: 'rounds', maxIterations: 3, do: roundStep(shape, timed, actions) }),
    });
  }
}

export class FixedDeployGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options, true);
  }
}

export class UntimedDeployGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options);
  }
}

export class TimedTurnGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options, true, 'sequential');
  }
}

function twoSeat(gameClass: GameDefinitionLike['gameClass'], gameType: string): GameDefinitionLike {
  return { gameClass, gameType, minPlayers: 2, maxPlayers: 2 };
}

// Watch time grows with commits, so a commit inside the round would move it if it were resolved again.
export class WatchDeployGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options, { watchSeconds: (ctx) => 40 + 10 * ctx.game.commits });
  }
}

export class WatchTurnGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options, { watchSeconds: () => 40 }, 'sequential');
  }
}

export class NoBattleDeployGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options, { watchSeconds: () => 0 });
  }
}

export class BadWatchDeployGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options, { watchSeconds: () => -5 });
  }
}

export const fixedDeployDefinition = twoSeat(FixedDeployGame, 'timed-step-fixed');
export const watchDeployDefinition = twoSeat(WatchDeployGame, 'timed-step-watch');
export const untimedDeployDefinition = twoSeat(UntimedDeployGame, 'timed-step-untimed');
export const timedTurnDefinition = twoSeat(TimedTurnGame, 'timed-step-turn');

class CommitRoundGame extends DeployGame {
  constructor(options: GameOptions) {
    super(options);
    this.setFlow({ root: roundStep('simultaneous', false, ['commit']) });
  }
}

export const commitRoundDefinition = twoSeat(CommitRoundGame, 'timed-step-commit-round');

export const seatOneWaitsForSeatTwo: BotStrategy = {
  candidateMoves: (game, seat, listMoves) => (seat === 1 && !(game as DeployGame).committed.includes(2) ? [] : listMoves()),
};

export const PLAYBACK_MS = 30_000;
const PLAYBACK_REASON = 'The battle is still playing back.';

function levelUp<G extends Game & { levelUps: number }>() {
  return Action.create<G>('levelUp')
    .disabled((ctx) => !ctx.game.stepOpenFor(PLAYBACK_MS) && PLAYBACK_REASON)
    .execute((_args, ctx) => {
      ctx.game.levelUps += 1;
    });
}

export class PlaybackGame extends DeployGame {
  levelUps = 0;

  constructor(options: GameOptions) {
    super(options, true, 'simultaneous', ['levelUp', 'commit']);
    this.registerAction(levelUp());
  }
}

export const playbackDefinition = twoSeat(PlaybackGame, 'timed-step-playback');

export class PlaybackTurnGame extends Game<PlaybackTurnGame, Player> {
  levelUps = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(levelUp());
    this.registerAction(Action.create('commit').execute(() => {}));
    this.setFlow({
      root: eachPlayer<PlaybackTurnGame>({ do: actionStep({ name: 'turn', actions: ['levelUp', 'commit'], timed: true }) }),
    });
  }
}

export const playbackTurnDefinition = twoSeat(PlaybackTurnGame, 'timed-step-playback-turn');

export const levelUpWhenAllowed: BotStrategy = {
  candidateMoves: (game, seat, listMoves) => {
    const moves = listMoves();
    const up = moves.filter((move) => move.action === 'levelUp');
    if (up.length > 0) return up;
    if (!(game as ClockGatedGame).levelledUp.includes(seat)) return [];
    return moves.filter((move) => move.action === 'done');
  },
};

class ClockGatedGame extends Game<ClockGatedGame, Player> {
  levelledUp: number[] = [];
  done: number[] = [];

  constructor(options: GameOptions, gate: 'validate' | 'disabled') {
    super(options);
    const offered = Action.create<ClockGatedGame>('levelUp')
      .condition({ 'not levelled up yet': (ctx) => !ctx.game.levelledUp.includes(ctx.player.seat) });
    const gated = gate === 'validate'
      ? offered.validate((_args, ctx) => ctx.game.stepOpenFor(PLAYBACK_MS) || PLAYBACK_REASON)
      : offered.disabled((ctx) => !ctx.game.stepOpenFor(PLAYBACK_MS) && PLAYBACK_REASON);
    this.registerAction(
      gated.execute((_args, ctx) => {
        ctx.game.levelledUp = [...ctx.game.levelledUp, ctx.player.seat];
      }),
    );
    this.registerAction(
      Action.create<ClockGatedGame>('done').execute((_args, ctx) => {
        ctx.game.done = [...ctx.game.done, ctx.player.seat];
      }),
    );
    this.setFlow({
      root: simultaneousActionStep<ClockGatedGame>({
        name: 'deploy',
        actions: ['levelUp', 'done'],
        playerDone: (ctx, player) => ctx.game.done.includes(player.seat),
        allDone: (ctx) => ctx.game.done.length === 2,
        timed: true,
      }),
    });
  }
}

class ValidateGatedGame extends ClockGatedGame {
  constructor(options: GameOptions) {
    super(options, 'validate');
  }
}

class DisabledGatedGame extends ClockGatedGame {
  constructor(options: GameOptions) {
    super(options, 'disabled');
  }
}

export const validateGatedDefinition = twoSeat(ValidateGatedGame, 'timed-step-validate-gated');
export const disabledGatedDefinition = twoSeat(DisabledGatedGame, 'timed-step-disabled-gated');
