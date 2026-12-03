import type { Game } from '../element/game.js';
import { encodeValue, decodeValue } from '../element/game-element.js';
import type { Player } from '../player/player.js';
import type { SerializedAction } from '../action/types.js';

export type SerializedReference =
  | { __elementRef: string }
  | { __elementId: number }
  | { __playerRef: number };

// No timestamp: a replay compares actionHistory, so two runs of one seed must serialize identically.
export function serializeAction(
  actionName: string,
  player: Player,
  args: Record<string, unknown>,
  game: Game,
  undoable?: boolean
): SerializedAction {
  const serialized: SerializedAction = {
    name: actionName,
    player: player.seat,
    args: encodeValue(args, game._ctx, `action '${actionName}'`, 'args') as Record<string, unknown>,
  };

  if (undoable === false) {
    serialized.undoable = false;
  }

  return serialized;
}

export function deserializeAction(
  serialized: SerializedAction,
  game: Game
): { actionName: string; player: Player; args: Record<string, unknown> } {
  const player = game.getPlayer(serialized.player);
  if (!player) {
    throw new Error(`Player at position ${serialized.player} not found.`);
  }

  return {
    actionName: serialized.name,
    player,
    args: decodeValue(serialized.args, game) as Record<string, unknown>,
  };
}

export function isSerializedReference(value: unknown): value is SerializedReference {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return '__elementRef' in value || '__elementId' in value || '__playerRef' in value;
}
