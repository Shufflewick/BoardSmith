import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
} from '../engine/index.js';
import { createTestGame } from './test-game.js';
import { simulateTutorial, type TutorialScenarioMove } from './simulate-tutorial.js';
import { assertTutorialCompletes } from './tutorial-assertions.js';
import { whenForced } from '../engine/tutorial/predicates.js';
import type { TutorialAdvanceCondition, TutorialDefinition } from '../engine/tutorial/types.js';

class DemoGame extends Game<DemoGame, Player> {
  // Keyed by String(seat): a persistentMap is backed by a JSON object, so its keys are strings (#149).
  movesPerSeat = this.persistentMap<string, number>('movesPerSeat');

  constructor(options: GameOptions) {
    super(options);

    const move = Action.create<DemoGame>('move')
      .prompt('Move your piece')
      .condition({
        'not in forced-capture position': (ctx) => {
          const moves = ctx.game.movesPerSeat.get(String(ctx.player.seat)) ?? 0;
          return moves < 2;
        },
      })
      .execute((_args, ctx) => {
        const seat = String(ctx.player.seat);
        const count = ctx.game.movesPerSeat.get(seat) ?? 0;
        ctx.game.movesPerSeat.set(seat, count + 1);
      });

    const capture = Action.create<DemoGame>('capture')
      .prompt('Capture (forced)')
      .condition({
        'forced capture available': (ctx) => {
          const moves = ctx.game.movesPerSeat.get(String(ctx.player.seat)) ?? 0;
          return moves >= 2;
        },
      })
      .execute((_args, ctx) => {
        ctx.game.movesPerSeat.set(String(ctx.player.seat), 0);
      });

    this.registerActions(move, capture);

    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({
          do: actionStep({ actions: ['move', 'capture'] }),
        }),
      }),
    });
  }
}

class DemoGameNoCaptureRule extends Game<DemoGameNoCaptureRule, Player> {
  constructor(options: GameOptions) {
    super(options);

    const move = Action.create('move')
      .prompt('Move your piece')
      .execute(() => {});

    this.registerActions(move);

    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({
          do: actionStep({ actions: ['move'] }),
        }),
      }),
    });
  }
}

const learnerWaiting: TutorialAdvanceCondition = {
  'the learner is offered nothing': (ctx) => ctx.game.getActionSpace(ctx.seat).actions.length === 0,
};

const DEMO_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    {
      id: 'intro',
      gate: { action: 'move' },
      advanceWhen: learnerWaiting,
    },
    {
      id: 'capture-tip',
      gate: { action: 'move' },
      advanceWhen: { ...whenForced('capture') },
    },
    {
      id: 'done',
      gate: { action: 'capture' },
      advanceWhen: learnerWaiting,
    },
  ],
};

const WALKTHROUGH: TutorialScenarioMove[] = [
  { action: 'move', expectStep: 'capture-tip' },
  { seat: 2, action: 'move' },
  { action: 'move', expectStep: 'capture-tip' },
  { seat: 2, action: 'move' },
  { action: 'capture', expectStep: 'done' },
];

describe('Tutorial CI Demo — criterion #3 proof', () => {
  it('intact rules: tutorial completes and all steps are visited', () => {
    const testGame = createTestGame(DemoGame, {
      playerCount: 2,
      playerNames: ['Learner', 'Opponent'],
      seed: 'tutorial-ci-demo-intact',
    });

    const result = simulateTutorial(testGame, DEMO_TUTORIAL, {
      scenario: () => WALKTHROUGH,
      seed: 'tutorial-ci-demo-intact',
    });

    assertTutorialCompletes(result);

    expect(result.stepsVisited).toEqual(['intro', 'capture-tip', 'done']);

    expect(result.finalStepId).toBe('done');
  });

  it('break #1 (gate drift): taught action gated out → simulateTutorial throws', () => {
    const brokenGateDef: TutorialDefinition = {
      learnerSeat: 1,
      steps: [
        {
          id: 'intro',
          gate: { action: 'capture' },
          advanceWhen: learnerWaiting,
        },
        {
          id: 'capture-tip',
          gate: { action: 'move' },
          advanceWhen: { ...whenForced('capture') },
        },
        {
          id: 'done',
          gate: { action: 'capture' },
          advanceWhen: learnerWaiting,
        },
      ],
    };

    const brokenGame = createTestGame(DemoGame, {
      playerCount: 2,
      playerNames: ['Learner', 'Opponent'],
      seed: 'tutorial-ci-demo-break1',
    });

    expect(() =>
      simulateTutorial(brokenGame, brokenGateDef, {
        scenario: () => WALKTHROUGH,
      }),
    ).toThrow(/Tutorial drift \(gate\)/);
  });

  it('break #2 (predicate drift): forced-capture rule removed → simulateTutorial throws', () => {
    const brokenGame = createTestGame(DemoGameNoCaptureRule, {
      playerCount: 2,
      playerNames: ['Learner', 'Opponent'],
      seed: 'tutorial-ci-demo-break2',
    });

    expect(() =>
      simulateTutorial(brokenGame, DEMO_TUTORIAL, {
        scenario: () => WALKTHROUGH,
      }),
    ).toThrow(/action 'capture' by seat 1 on step 'capture-tip' failed/);
  });
});
