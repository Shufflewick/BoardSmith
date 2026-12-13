import { stateChecksum } from '../../realtime/checksum.js';
import { runStep, startState, type InputValue, type RealtimeGame, type StepRecord } from '../../realtime/game.js';

export const SMOKE_STEPS = 200;
const SMOKE_SEED = 'boardsmith-validate';

// Fixed relay numbers, so both plays see the same steps; Knuth's multiplier spreads them over 32 bits.
const smokeStep = (index: number, bots: readonly number[]): StepRecord<InputValue> => ({
  inputs: {},
  ...(bots.length === 0 ? {} : { bots }),
  reveal: (index * 2654435761) % 2 ** 32,
});

function checksumsOfOnePlay(game: RealtimeGame<unknown, InputValue>, seats: number, bots: readonly number[]): number[] {
  const match = { seed: SMOKE_SEED, seats };
  let state = startState(game, match);
  const checksums = [stateChecksum(state)];
  for (let index = 0; index < SMOKE_STEPS; index += 1) {
    state = runStep(game, match, state, smokeStep(index, bots), index);
    checksums.push(stateChecksum(state));
  }
  return checksums;
}

function problemAt(game: RealtimeGame<unknown, InputValue>, seats: number, withBots: boolean): string | null {
  const bots = withBots ? Array.from({ length: seats }, (_, index) => index + 1) : [];
  const where = `At ${seats} seat(s)${withBots ? ' with a bot at every seat' : ''}`;
  let first: number[];
  let second: number[];
  try {
    first = checksumsOfOnePlay(game, seats, bots);
    second = checksumsOfOnePlay(game, seats, bots);
  } catch (error) {
    return `${where}, playing ${SMOKE_STEPS} steps ${withBots ? 'with only bot input' : 'with no input'} failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  const split = first.findIndex((checksum, index) => checksum !== second[index]);
  if (split === -1) return null;
  return (
    `${where}, playing the same seed and steps twice gave different states ${split === 0 ? 'after setup' : `after step ${split - 1}`}, ` +
    'so browsers playing the same match would split apart. Look for Math.random, a clock, or state kept outside the state the step returns.'
  );
}

// Without bots this reaches no input-dependent code, and bots reach only what botInput sends, so the lint stays the real guard against Math.random.
export function realtimeSmokeProblems(game: RealtimeGame<unknown, InputValue>): string[] {
  const seatCounts = [...new Set([game.seats.min, game.seats.max])];
  const plays = game.botInput === undefined ? [false] : [false, true];
  return seatCounts.flatMap((seats) => plays.flatMap((withBots) => problemAt(game, seats, withBots) ?? []));
}
