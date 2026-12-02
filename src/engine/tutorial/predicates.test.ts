import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
} from '../index.js';
import { GameRunner } from '../../runtime/runner.js';
import type { TutorialAdvanceCondition, TutorialGateContext } from './types.js';
// Type imports are erased; this links the test to the file for verify's related-tests check.
import './types.js';
import { whenForced } from './predicates.js';

class PredicateTestGame extends Game<PredicateTestGame, Player> {
  forcedMode: boolean = false;

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);

    const moveAction = Action.create('move')
      .prompt('Move')
      .execute(() => {
        // no-op for predicate testing
      });

    const passAction = Action.create('pass')
      .prompt('Pass')
      .condition({
        'pass allowed when not forced': (ctx) =>
          !(ctx.game as PredicateTestGame).forcedMode,
      })
      .execute(() => {
        // no-op for predicate testing
      });

    this.registerActions(moveAction, passAction);

    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({
          do: actionStep({ actions: ['move', 'pass'] }),
        }),
      }),
    });
  }
}

function makeRunner(): GameRunner<PredicateTestGame> {
  const runner = new GameRunner<PredicateTestGame>({
    GameClass: PredicateTestGame,
    gameType: 'predicate-test',
    gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
  });
  runner.start();
  return runner;
}

function evalCondition(
  condition: TutorialAdvanceCondition,
  game: Game,
  seat: number,
): boolean {
  const fn = Object.values(condition)[0];
  if (!fn) throw new Error('condition is empty');
  const ctx: TutorialGateContext = { game, seat };
  return fn(ctx);
}

describe('whenForced(actionName)', () => {
  it('returns a labeled condition with a descriptive key', () => {
    const key = Object.keys(whenForced('move'))[0];
    expect(key).toBe('move is the only available action');
  });

  it('is FALSE when multiple actions are available', () => {
    const runner = makeRunner();
    const condition = whenForced('move');
    expect(evalCondition(condition, runner.game, 1)).toBe(false);
  });

  it('is TRUE when the named action is the sole available action', () => {
    const runner = makeRunner();
    runner.game.forcedMode = true;
    const condition = whenForced('move');
    expect(evalCondition(condition, runner.game, 1)).toBe(true);
  });

  it('is FALSE when a DIFFERENT action is the sole available one', () => {
    const runner = makeRunner();
    runner.game.forcedMode = true;
    const condition = whenForced('pass');
    expect(evalCondition(condition, runner.game, 1)).toBe(false);
  });

  it('is FALSE when the seat has no player', () => {
    const runner = makeRunner();
    runner.game.forcedMode = true;
    const condition = whenForced('move');
    expect(evalCondition(condition, runner.game, 99)).toBe(false);
  });

  it('is TRUE when the open step offers only the named action, though another registered action passes its condition', () => {
    const runner = makeMoveOnlyStepRunner();
    expect(runner.game.getAvailableActions(runner.game.getPlayer(1)!).map((a) => a.name)).toEqual(['move', 'pass']);
    expect(evalCondition(whenForced('move'), runner.game, 1)).toBe(true);
  });

  it('is FALSE for a seat the open step is not waiting on, though only the named action passes its condition', () => {
    const runner = makeRunner();
    runner.game.forcedMode = true;
    expect(evalCondition(whenForced('move'), runner.game, 2)).toBe(false);
  });
});

class MoveOnlyStepGame extends Game<MoveOnlyStepGame, Player> {
  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerActions(
      Action.create('move').prompt('Move').execute(() => {}),
      Action.create('pass').prompt('Pass').execute(() => {}),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({ do: actionStep({ actions: ['move'] }) }),
      }),
    });
  }
}

function makeMoveOnlyStepRunner(): GameRunner<MoveOnlyStepGame> {
  const runner = new GameRunner<MoveOnlyStepGame>({
    GameClass: MoveOnlyStepGame,
    gameType: 'move-only-step-test',
    gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
  });
  runner.start();
  return runner;
}
