import type { Game } from '../engine/index.js';
import type { TutorialDefinition } from '../engine/tutorial/types.js';
import { autoAdvanceTutorial, initialProgress, validateTutorialDefinition } from '../engine/tutorial/progress.js';
import { startTutorialMode } from '../engine/tutorial/start.js';
import { getActiveStep } from '../engine/tutorial/gate.js';
import type { TestGame } from './test-game.js';

/**
 * A single scripted player action in a tutorial scenario.
 */
export interface TutorialScenarioMove {
  /**
   * Seat override for this move.
   *
   * Defaults to the tutorial's `learnerSeat`.
   */
  seat?: number;

  /** Action name to perform. */
  action: string;

  /** Arguments for the action. Defaults to `{}`. */
  args?: Record<string, unknown>;

  /**
   * Expected step id AFTER this move completes and auto-advance runs.
   *
   * When set, `simulateTutorial` asserts that the learner's tutorial has
   * advanced to this step, whichever seat made the move: only the learner
   * has a tutorial. If the `advanceWhen` predicate did not fire,
   * the call throws:
   * `"Tutorial drift (predicate): expected advance to '<x>' did not fire."`
   */
  expectStep?: string;
}

/**
 * Options for `simulateTutorial`.
 */
export interface SimulateTutorialOptions<G extends Game> {
  /**
   * Builds the ordered list of scripted moves from the game. It is called once,
   * after the tutorial has started and its `setup` has run, so the moves can
   * name the elements `setup` created.
   */
  scenario: (game: G) => TutorialScenarioMove[];

  /**
   * Declared expectation of the seed governing this run.
   *
   * The game's RNG is seeded once, at `createTestGame(GameClass, { seed })` —
   * an already-started game cannot be reseeded here. If you pass `seed` and it
   * does not match `testGame.seed`, `simulateTutorial` throws immediately
   * (fail-loud: the run would NOT be governed by the seed you named).
   *
   * Omit this option in new code — the effective seed is always recorded on
   * `SimulateTutorialResult.seed` (taken from `testGame.seed`).
   */
  seed?: string;
}

/**
 * Result returned by `simulateTutorial` after a scenario run.
 */
export interface SimulateTutorialResult {
  /**
   * Whether the tutorial for the learner seat reached `status: 'completed'`.
   *
   * `true` only when the last step's `advanceWhen` fired and the engine
   * advanced past it. A tutorial with no `advanceWhen` on the last step
   * will always return `false` here — design your last step with an
   * `advanceWhen` predicate that fires when the learner finishes.
   */
  completed: boolean;

  /**
   * The step id the tutorial rested on for the learner seat at the end of the
   * run, or `null` when no tutorial progress exists for that seat.
   */
  finalStepId: string | null;

  /**
   * Step ids visited by the learner seat during the run, in visit order,
   * deduplicated. Each step appears at most once (tutorials are forward-only).
   */
  stepsVisited: string[];

  /**
   * The effective seed governing the run (`testGame.seed`): the seed the
   * `TestGame` was created with, or the fixed literal default (`'test-seed'`)
   * when none was supplied. Recorded for traceability — recreate the
   * `TestGame` with this seed and replay the same scenario to reproduce
   * the run exactly.
   */
  seed: string;
}

/**
 * Run a scripted tutorial scenario through a `TestGame` and assert engine
 * invariants at each step.
 *
 * **Three drift dimensions detected:**
 *
 * 1. **Gate drift**: a scripted action that is excluded by the active step's
 *    gate throws immediately, naming the step id and the gate reason.
 * 2. **Predicate drift**: a move with `expectStep` set throws if
 *    `advanceWhen` did not advance to that step after the action.
 * 3. **Non-completion**: use `assertTutorialCompletes(result)` after the run
 *    to assert `result.completed === true`.
 *
 * Seed the `TestGame` at creation for reproducible runs; an already-started
 * game cannot be reseeded here. The effective seed is recorded on the result.
 *
 * @param testGame - A started `TestGame`. The tutorial is attached to
 *   `testGame.game` and started for its `learnerSeat` exactly as a game
 *   created in tutorial mode starts it: setup applied after the game's own
 *   opening, and progress for the learner alone. The game ends when the
 *   tutorial completes.
 *
 * @throws {Error} on gate drift, predicate drift, action failure, or a
 *   `seed` option that mismatches `testGame.seed`.
 *
 * @example
 * ```typescript
 * const testGame = createTestGame(CheckersGame, { playerCount: 2, seed: 'pinned' });
 * const result = simulateTutorial(testGame, TUTORIAL_DEF, {
 *   // Called after the tutorial's setup, so it names the pieces setup placed.
 *   scenario: (game) => [
 *     { action: 'move', args: { piece: game.first(Checker, 'red-1')!, to: 'd4' }, expectStep: 'capture-intro' },
 *     { action: 'move', args: { piece: game.first(Checker, 'red-1')!, to: 'f6' } },
 *   ],
 * });
 * assertTutorialCompletes(result);
 * ```
 */
export function simulateTutorial<G extends Game>(
  testGame: TestGame<G>,
  tutorialDef: TutorialDefinition,
  options: SimulateTutorialOptions<G>,
): SimulateTutorialResult {
  // An already-started game cannot be reseeded, so a mismatched seed is refused before touching the game.
  if (options.seed !== undefined && options.seed !== testGame.seed) {
    throw new Error(
      `simulateTutorial: options.seed ('${options.seed}') does not match the TestGame's seed ('${testGame.seed}'). ` +
      `The game's RNG is seeded once, at createTestGame — pass the seed there ` +
      `(createTestGame(GameClass, { seed: '${options.seed}' })) and either drop options.seed or pass the same value.`,
    );
  }

  if (tutorialDef.seed !== undefined && tutorialDef.seed !== testGame.seed) {
    throw new Error(
      `simulateTutorial: the tutorial plays from seed '${tutorialDef.seed}', but the TestGame was created with seed '${testGame.seed}', ` +
      `so this run would not match the tutorial as players see it. Create the TestGame with createTestGame(GameClass, { seed: '${tutorialDef.seed}' }).`,
    );
  }

  validateTutorialDefinition(tutorialDef);
  const seat = tutorialDef.learnerSeat;

  testGame.game.tutorialDefinition = tutorialDef;

  const stepsVisited: string[] = [];
  let lastRecordedStep: string | null = null;

  const recordStep = (stepId: string | null | undefined) => {
    if (!stepId || stepId === lastRecordedStep) return;
    lastRecordedStep = stepId;
    stepsVisited.push(stepId);
  };
  const recordCurrentStep = () => recordStep(testGame.game.tutorialProgress.get(seat)?.stepId);
  recordStep(initialProgress(tutorialDef).stepId);

  const refusal = startTutorialMode(testGame.game, tutorialDef);
  if (refusal) throw new Error(`simulateTutorial: ${refusal}`);
  recordCurrentStep();

  for (const move of options.scenario(testGame.game)) {
    const moveSeat = move.seat ?? seat;

    const disabledActions = testGame.game.getDisabledActions(moveSeat);
    if (move.action in disabledActions) {
      const activeStep = getActiveStep(testGame.game, moveSeat);
      throw new Error(
        `Tutorial drift (gate): action '${move.action}' is disabled on step '${activeStep?.id ?? 'unknown'}'. ` +
        `Gate reason: ${disabledActions[move.action]}. ` +
        `Update the scenario to match the step's gate or fix the tutorial definition.`,
      );
    }

    // tryAction, so the error below can name the active tutorial step.
    const result = testGame.tryAction(moveSeat, move.action, move.args ?? {});
    if (!result.success) {
      const activeStep = getActiveStep(testGame.game, seat);
      throw new Error(
        `Tutorial scenario: action '${move.action}' by seat ${moveSeat} on step '${activeStep?.id ?? 'unknown'}' failed. ` +
        `Error: ${result.error ?? 'unknown error'}`,
      );
    }

    for (const [s, progress] of testGame.game.tutorialProgress.entries()) {
      if (progress.status === 'running') {
        autoAdvanceTutorial(testGame.game, s);
      }
    }

    recordCurrentStep();

    if (move.expectStep !== undefined) {
      // The raw stepId, since getActiveStep returns null once the tutorial completes.
      const currentProgress = testGame.game.tutorialProgress.get(seat);
      const actualStepId = currentProgress?.stepId ?? null;

      if (actualStepId !== move.expectStep) {
        throw new Error(
          `Tutorial drift (predicate): expected advance to '${move.expectStep}' did not fire. ` +
          `Tutorial for seat ${seat} is on step '${actualStepId ?? 'none'}'. ` +
          `Check the advanceWhen predicate for step '${move.expectStep}'.`,
        );
      }
    }
  }

  const finalProgress = testGame.game.tutorialProgress.get(seat);
  const completed = finalProgress?.status === 'completed';
  const finalStepId = finalProgress?.stepId ?? null;

  return { completed, finalStepId, stepsVisited, seed: testGame.seed };
}
