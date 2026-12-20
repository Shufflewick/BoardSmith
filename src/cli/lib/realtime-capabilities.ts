import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';

/**
 * What a published real-time bundle can be asked to do, as its manifest's `capabilities`.
 *
 * A real-time game runs in its players' browsers in step with a relay, so it answers false to
 * everything but `spectators` and `bots`: a page past the last seat watches the steps the relay
 * sends, and a game that defines `botInput` lets its host give seats to bots.
 */
export interface RealtimeCapabilities {
  table: false;
  world: false;
  undo: false;
  spectators: true;
  bots: boolean;
  crossSessionState: false;
  timedSteps: false;
}

type RealtimeRules = Pick<RealtimeGame<unknown, InputValue>, 'seats' | 'botInput'>;

export function realtimeCapabilities(game: RealtimeRules): RealtimeCapabilities {
  return { table: false, world: false, undo: false, spectators: true, bots: typeof game.botInput === 'function', crossSessionState: false, timedSteps: false };
}

function seatProblem(seats: unknown): string | undefined {
  const { min, max } = (typeof seats === 'object' && seats !== null ? seats : {}) as { min?: unknown; max?: unknown };
  if (!Number.isInteger(min) || !Number.isInteger(max)) {
    return (
      'boardsmith.json declares "backend": "realtime", but the rules entry\'s realtimeGame declares no usable seat range. ' +
      'Declare it as whole numbers, e.g. `seats: { min: 1, max: 4 }`: a host seats the game within it, and the manifest\'s playerCount comes from it.'
    );
  }
  if ((min as number) < 1) return `realtimeGame.seats.min is ${min}, but a game needs at least one seat. Set it to 1 or more.`;
  if ((min as number) > (max as number)) {
    return `realtimeGame.seats.min (${min}) is more than seats.max (${max}), so there is no seat count to play this game at. Set min to at most max.`;
  }
  return undefined;
}

export function realtimeCapabilityProblems(game: RealtimeRules): string[] {
  const seats = seatProblem(game.seats);
  const { botInput } = game as { botInput?: unknown };
  const botProblem = botInput === undefined || typeof botInput === 'function'
    ? []
    : [`realtimeGame.botInput is ${botInput === null ? 'null' : typeof botInput === 'object' ? 'an object' : `a ${typeof botInput}`}, but it must be a function, ` +
      '(state, { seat, random }) => input or null, or be left out for a game without bots.'];
  return [...(seats === undefined ? [] : [seats]), ...botProblem];
}
