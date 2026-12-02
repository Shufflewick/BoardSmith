import type { Game } from '../element/game.js';
import type { TutorialDefinition } from './types.js';
import { changing } from '../element/state-version.js';
import { dueSeats } from '../flow/seat-activity.js';
import { autoAdvanceTutorial, initialProgress } from './progress.js';

export function learnerSeatRefusal(learnerSeat: number, player: number, playerCount: number): string | undefined {
  if (learnerSeat > playerCount) {
    return `This tutorial is for seat ${learnerSeat}, but this table has ${playerCount} seats, so no one can start it. ` +
      `Start it on a table of at least ${learnerSeat} players, or set the tutorial's learnerSeat to a seat this table has.`;
  }
  if (player !== learnerSeat) {
    return `This tutorial is for seat ${learnerSeat}, so seat ${player} cannot start it. Start it from seat ${learnerSeat}.`;
  }
  return undefined;
}

// A refusal may leave the game changed, so the caller must discard it.
export function startTutorial(game: Game, tutorial: TutorialDefinition, player: number): string | undefined {
  const seatRefusal = learnerSeatRefusal(tutorial.learnerSeat, player, game.players.length);
  if (seatRefusal) return seatRefusal;
  // A finished game stays finished: the restart below could revive its flow while its phase reads 'finished'.
  if (game.phase === 'finished') {
    return 'The tutorial cannot start because this game is over. Start a new game, then start the tutorial.';
  }
  const setup = tutorial.setup;
  if (setup) changing(game._ctx, () => setup(game));
  const due = dueSeats(game.restartFlowForTutorial(tutorial.learnerSeat));
  if (!due.includes(player)) {
    const toMove = due.length > 0 ? `seat ${due.join(', ')} is` : 'no seat is';
    return `The tutorial cannot start for seat ${player}: when the game restarts for the tutorial, ` +
      `${toMove} to move, not seat ${player}. The game's flow gives the opening turn to a set seat, ` +
      `so set the tutorial's learnerSeat to the seat that moves first.`;
  }
  game.tutorialProgress.set(player, initialProgress(tutorial));
  autoAdvanceTutorial(game, player);
  return undefined;
}
