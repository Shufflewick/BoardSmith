import type { Game, GameClass } from '../engine/index.js';
import type { SeatSnapshot } from '../engine/utils/index.js';
import { createSeatSnapshot } from '../engine/utils/index.js';
import { mintSeed } from '../utils/random.js';
import { mintElementIdKey } from '../engine/element/element-ids.js';
import { restoreSeatCopy } from './search-copy.js';

/**
 * What one bot seat may know of a game, as plain JSON a host can send to
 * another machine to search: the seat's own view of the board, its messages,
 * the flow, the game's options and a random state of its own.
 */
export type SearchPosition = Omit<SeatSnapshot, 'hiddenIdRemap' | 'sequence'> & {
  /** The seat this position is for, counted from 1. */
  seat: number;
};

export function searchPositionForSeat(game: Game, gameType: string, seat: number): SearchPosition {
  const snapshot = createSeatSnapshot(game, gameType, undefined, { forSeat: seat, reseed: mintSeed() });
  // The seat's flow still names hidden elements by their real ids; its search copy holds them relinked to the seat's placeholders.
  const flowState = restoreSeatCopy(game.constructor as GameClass, snapshot, seat, snapshot.randomState).getFlowState() ?? undefined;
  // The creation count would tell how many hidden elements were made between turns (#447).
  const { hiddenIdRemap: _remap, sequence: _sequence, ...view } = snapshot;
  // A placeholder id is the real id through a cipher under this key, so whoever held it could read every hidden card back (#447).
  return { ...view, flowState, seat, gameOptions: { ...view.gameOptions, elementIdKey: mintElementIdKey() } };
}

export function restoreSearchPosition<G extends Game>(GameClass: GameClass<G>, position: SearchPosition): G {
  return restoreSeatCopy(GameClass, position, position.seat, position.randomState);
}
