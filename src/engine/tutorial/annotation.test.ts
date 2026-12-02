import { describe, it, expect } from 'vitest';
import { Game, Player, Space, Action, type FlowDefinition, loop, eachPlayer, actionStep, type FlowContext } from '../index.js';
import { GameRunner } from '../../runtime/runner.js';
import { initialProgress, nextProgress } from './progress.js';
import { getActiveTutorialStepView } from './gate.js';
import type { Annotation, AnnotationTarget, TutorialDefinition } from './types.js';

// Compile-time check only: tsc rejects the file if any of these shapes is wrong.

const _elementAnnotation: Annotation = {
  text: 'Move your piece to d4',
  target: { kind: 'element', ref: { notation: 'd4' } } satisfies AnnotationTarget,
  placement: 'auto',
};

const _actionAnnotation: Annotation = {
  text: 'Click the Move button',
  target: { kind: 'action', actionName: 'move' } satisfies AnnotationTarget,
};

const _panelAnnotation: Annotation = {
  text: 'Look at the action panel',
  target: { kind: 'panel' } satisfies AnnotationTarget,
  placement: 'bottom',
};

const _allKinds: Annotation[] = [_elementAnnotation, _actionAnnotation, _panelAnnotation];
void _allKinds;

class AnnotationTestGame extends Game<AnnotationTestGame, Player> {
  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);

    this.registerElements([AnnotationSpace]);

    const moveAction = Action.create('move')
      .prompt('Move a piece')
      .chooseFrom('piece', { choices: ['a', 'b', 'c'] })
      .execute(() => {});

    const passAction = Action.create('pass')
      .prompt('Pass')
      .execute(() => {});

    this.registerActions(moveAction, passAction);

    const flow: FlowDefinition = {
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({
          do: actionStep({ actions: ['move', 'pass'] }),
        }),
      }),
    };
    this.setFlow(flow);
  }
}

class AnnotationSpace extends Space<AnnotationTestGame> {}

const CONTENT_ANNOTATIONS: Annotation[] = [
  {
    text: 'Move your piece to d4',
    target: { kind: 'element', ref: { notation: 'd4' } },
  },
  {
    text: 'This is a floating bubble with no target',
  },
];

const ANNOTATION_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    {
      id: 'step-with-content',
      gate: { action: 'move' },
      content: CONTENT_ANNOTATIONS,
    },
    {
      id: 'step-without-content',
      gate: { action: 'pass' },
    },
  ],
};

describe('annotation content model — projection round-trip', () => {
  it('content deep-equals the authored array through getActiveTutorialStepView', () => {
    const runner = new GameRunner<AnnotationTestGame>({
      GameClass: AnnotationTestGame,
      gameType: 'annotation-test',
      gameOptions: {
        playerCount: 2,
        playerNames: ['Alice', 'Bob'],
        seed: 'annotation-test',
        tutorial: ANNOTATION_TUTORIAL,
      },
    });
    runner.start();

    runner.game.tutorialProgress.set(1, initialProgress(ANNOTATION_TUTORIAL));

    const view = getActiveTutorialStepView(runner.game, 1);

    expect(view).toBeDefined();
    expect(view!.stepId).toBe('step-with-content');
    expect(view!.content).toEqual(CONTENT_ANNOTATIONS);
  });

  it('content is absent from the view when the step has no content', () => {
    const runner = new GameRunner<AnnotationTestGame>({
      GameClass: AnnotationTestGame,
      gameType: 'annotation-test-no-content',
      gameOptions: {
        playerCount: 2,
        playerNames: ['Alice', 'Bob'],
        seed: 'annotation-test-no-content',
        tutorial: ANNOTATION_TUTORIAL,
      },
    });
    runner.start();

    runner.game.tutorialProgress.set(1, initialProgress(ANNOTATION_TUTORIAL));
    runner.game.tutorialProgress.set(1, nextProgress(ANNOTATION_TUTORIAL, 'step-with-content'));

    const view = getActiveTutorialStepView(runner.game, 1);

    expect(view).toBeDefined();
    expect(view!.stepId).toBe('step-without-content');
    expect('content' in view!).toBe(false);
  });

  it('all three AnnotationTarget kinds survive the projection', () => {
    const allKindsTutorial: TutorialDefinition = {
      learnerSeat: 1,
      steps: [
        {
          id: 'all-kinds',
          gate: { action: 'move' },
          content: [
            {
              text: 'Element annotation',
              target: { kind: 'element', ref: { notation: 'a1' } },
            },
            {
              text: 'Action annotation',
              target: { kind: 'action', actionName: 'move' },
            },
            {
              text: 'Panel annotation',
              target: { kind: 'panel' },
              placement: 'center',
            },
          ],
        },
      ],
    };

    const runner = new GameRunner<AnnotationTestGame>({
      GameClass: AnnotationTestGame,
      gameType: 'annotation-test-all-kinds',
      gameOptions: {
        playerCount: 2,
        playerNames: ['Alice', 'Bob'],
        seed: 'annotation-test-all-kinds',
        tutorial: allKindsTutorial,
      },
    });
    runner.start();

    runner.game.tutorialProgress.set(1, initialProgress(allKindsTutorial));

    const view = getActiveTutorialStepView(runner.game, 1);

    expect(view).toBeDefined();
    expect(view!.content).toHaveLength(3);

    const [elementAnn, actionAnn, panelAnn] = view!.content!;

    expect(elementAnn.target).toEqual({ kind: 'element', ref: { notation: 'a1' } });
    expect(actionAnn.target).toEqual({ kind: 'action', actionName: 'move' });
    expect(panelAnn.target).toEqual({ kind: 'panel' });
    expect(panelAnn.placement).toBe('center');
  });
});
