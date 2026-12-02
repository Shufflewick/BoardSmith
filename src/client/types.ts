import type { PublicFlowState } from '../engine/index.js';
import type { PlayerGameState } from '../session/types.js';

export type { PublicFlowState };

/** `state` is the session's `PlayerGameState`, exported by `boardsmith/session`. */
export interface GameState {
  /** Flow state (turn info, available actions) */
  flowState: PublicFlowState;

  /** Player-specific state */
  state: PlayerGameState;

  /** This player's seat */
  playerSeat: number;

  /** Whether this seat is a spectator */
  isSpectator: boolean;
}
