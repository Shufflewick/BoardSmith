import type { Game, GameClass, GameOptions, RandomState } from '../engine/index.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';
import { createSeatSnapshot, snapshotFlowState, snapshotTree } from '../engine/utils/index.js';
import { constructGame } from '../engine/element/game.js';
import { adoptSeatView, applyDeterminization } from './determinization.js';
import type { DeterminizeSampler } from './types.js';

/** A sampler and the seeded [0, 1) source it draws from. */
export interface WorldSample {
  determinize: DeterminizeSampler;
  rng: () => number;
}

// Adopts the serialized tree and never replays history: selection-step putInto mutations are not in action history, so a replay would lose them.
export function restoreSeatCopy<G extends Game>(
  GameClass: GameClass<G>,
  snapshot: GameStateSnapshot,
  seat: number,
  randomState: RandomState,
  sample?: (game: G) => void,
): G {
  // Required for the game's own options; snapshot.seed is the bot's search seed.
  const gameOptions = snapshot.gameOptions;
  if (gameOptions === undefined) {
    throw new Error(
      'MCTS bot cannot restore a snapshot without gameOptions: the search game must be built ' +
        "with the game's own options and seed. Capture it with createSeatSnapshot, which records them.",
    );
  }

  const game = constructGame(GameClass, gameOptions as GameOptions);
  game._ctx._searchCopySeat = seat;

  // The seat's log rides along for rules that read game.messages; adoptIds because a search position never carries the key that minted its ids (#1943).
  game.loadSerializedState(snapshotTree(snapshot), { messageLog: snapshot.messageLog ?? [], adoptIds: true });
  adoptSeatView(game, seat);

  if (snapshot.sequence !== undefined) {
    game._ctx.sequence = snapshot.sequence;
  }
  game._hostNow = snapshot.now;

  // The search game's own RNG position, never the live game's (#776).
  game.setRandomState(randomState);

  // hiddenIdRemap exists only on a forSeat snapshot; without it a marker for an anonymized hidden child refuses to relink (#947).
  const flowState = snapshotFlowState(snapshot);
  if (flowState) {
    game.restoreFlowState(flowState, snapshot.hiddenIdRemap);
  }

  sample?.(game);
  game._afterRestoreSubtree();
  return game;
}

/**
 * The copy of `game` the bot searches for `seat`, built the way the bot builds
 * it, so a game can test its sampler and `afterRestore` hooks against it.
 *
 * @param game - The live game, holding the whole truth
 * @param seat - 1-indexed seat whose view the copy is built from
 * @param seed - The copy's own random seed, as the bot gives each search copy one
 * @param sample - The game's sampler and its [0, 1) source; without it the copy
 *   keeps what the seat was not told redacted
 * @throws {DeterminizationError} if the sampler throws, or contradicts the view
 * @throws {Error} if the game has no such seat
 */
export function searchCopyForSeat<G extends Game>(game: G, seat: number, seed: string, sample?: WorldSample): G {
  if (game.getPlayer(seat) === undefined) {
    throw new Error(`searchCopyForSeat was given seat ${seat}, but this game has seats 1 to ${game.players.length}. Seats count from 1.`);
  }
  const snapshot = createSeatSnapshot(game, '', undefined, { forSeat: seat, reseed: seed });
  return restoreSeatCopy(
    game.constructor as GameClass<G>, snapshot, seat, snapshot.randomState,
    sample && ((copy) => applyDeterminization(copy, seat, sample.determinize, sample.rng)),
  );
}
