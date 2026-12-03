import { stateChecksum } from '../../realtime/checksum.js';
import { runStep, startState, type InputValue, type RealtimeGame, type StepRecord } from '../../realtime/game.js';

/** Steps the smoke check plays at each end of the game's seat range. */
export const SMOKE_STEPS = 200;
const SMOKE_SEED = 'boardsmith-validate';

// Fixed relay numbers, so both plays see the same steps; Knuth's multiplier spreads them over 32 bits.
const smokeStep = (index: number): StepRecord<InputValue> => ({ inputs: {}, reveal: (index * 2654435761) % 2 ** 32 });

function checksumsOfOnePlay(game: RealtimeGame<unknown, InputValue>, seats: number): number[] {
  const match = { seed: SMOKE_SEED, seats };
  let state = startState(game, match);
  const checksums = [stateChecksum(state)];
  for (let index = 0; index < SMOKE_STEPS; index += 1) {
    state = runStep(game, match, state, smokeStep(index), index);
    checksums.push(stateChecksum(state));
  }
  return checksums;
}

function problemAt(game: RealtimeGame<unknown, InputValue>, seats: number): string | null {
  let first: number[];
  let second: number[];
  try {
    first = checksumsOfOnePlay(game, seats);
    second = checksumsOfOnePlay(game, seats);
  } catch (error) {
    return `At ${seats} seat(s), playing ${SMOKE_STEPS} steps with no input failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  const split = first.findIndex((checksum, index) => checksum !== second[index]);
  if (split === -1) return null;
  return (
    `At ${seats} seat(s), playing the same seed and steps twice gave different states ${split === 0 ? 'after setup' : `after step ${split - 1}`}, ` +
    'so browsers playing the same match would split apart. Look for Math.random, a clock, or state kept outside the state the step returns.'
  );
}

/**
 * Plays the game twice from one seed with no input at its fewest and most seats, and compares the checksum of the
 * state after setup and every step. Inputs reach no input-dependent code here, so this is a smoke check; the
 * whole-number lint is the reliable guard against Math.random and fractions.
 */
export function realtimeSmokeProblems(game: RealtimeGame<unknown, InputValue>): string[] {
  const seatCounts = [...new Set([game.seats.min, game.seats.max])];
  return seatCounts.flatMap((seats) => problemAt(game, seats) ?? []);
}
