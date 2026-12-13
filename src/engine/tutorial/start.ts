import type { Game } from '../element/game.js';
import type { GameTutorial, TutorialChoice, TutorialDefinition, TutorialScriptedMove } from './types.js';
import { changing } from '../element/state-version.js';
import { autoAdvanceTutorial, initialProgress, validateGameTutorial } from './progress.js';
import { getActiveStep } from './gate.js';
import { chooseTutorial, tutorialLearner } from './lesson.js';

export type ChosenTutorial = { lesson: TutorialDefinition; lessonId?: string };

export function tutorialProblem(tutorial: GameTutorial): string | undefined {
  try {
    validateGameTutorial(tutorial);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// The tutorial or lesson a tutorial-mode game plays, or why the game's tutorial cannot play it.
export function tutorialToPlay(tutorial: GameTutorial, choice: TutorialChoice): ChosenTutorial | string {
  const problem = tutorialProblem(tutorial);
  if (problem !== undefined) return problem;
  const lesson = chooseTutorial<TutorialDefinition>(tutorial, choice);
  if (typeof lesson === 'string') return lesson;
  return { lesson, ...(choice !== true && { lessonId: choice.lesson }) };
}

// lessonId names the course lesson `tutorial` is, so every later op finds the same lesson again.
export function startTutorialMode(game: Game, tutorial: TutorialDefinition, lessonId?: string): string | undefined {
  const { learnerSeat } = tutorial;
  if (learnerSeat > game.players.length) {
    return `This tutorial is for seat ${learnerSeat}, but this table has ${game.players.length} seats. ` +
      `Create it at a table of at least ${learnerSeat} players, or set the tutorial's learnerSeat to a seat this table has.`;
  }
  const setup = tutorial.setup;
  if (setup) {
    changing(game._ctx, () => setup(game));
    // The opening already offered the due seat its actions, from the board before setup changed it.
    game.refreshAwaitingActions();
  }
  game.tutorialProgress.set(learnerSeat, { ...initialProgress(tutorial), ...(lessonId !== undefined && { lessonId }) });
  autoAdvanceTutorial(game, learnerSeat);
  return undefined;
}

export function scriptedTutorialMove(game: Game, seat: number): TutorialScriptedMove | undefined {
  const learnerSeat = tutorialLearner(game);
  if (learnerSeat === undefined || learnerSeat === seat) return undefined;
  return getActiveStep(game, learnerSeat)?.scriptedMove?.({ game, seat });
}
