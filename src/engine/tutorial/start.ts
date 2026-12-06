import type { Game } from '../element/game.js';
import type { TutorialDefinition, TutorialScriptedMove } from './types.js';
import { changing } from '../element/state-version.js';
import { autoAdvanceTutorial, initialProgress } from './progress.js';
import { getActiveStep } from './gate.js';

export function startTutorialMode(game: Game, tutorial: TutorialDefinition): string | undefined {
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
  game.tutorialProgress.set(learnerSeat, initialProgress(tutorial));
  autoAdvanceTutorial(game, learnerSeat);
  return undefined;
}

export function scriptedTutorialMove(game: Game, seat: number): TutorialScriptedMove | undefined {
  const learnerSeat = game.tutorialDefinition?.learnerSeat;
  if (learnerSeat === undefined || learnerSeat === seat) return undefined;
  return getActiveStep(game, learnerSeat)?.scriptedMove?.({ game, seat });
}
