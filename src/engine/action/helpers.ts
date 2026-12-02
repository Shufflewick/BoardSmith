import type { Game } from '../element/game.js';
import type { Player } from '../player/player.js';
import type { ActionContext } from './types.js';
import { stateChanged } from '../element/state-version.js';
import { ownValue, setOwnValue } from '../../utils/own-key.js';

/**
 * Return type for actionTempState helper.
 * Provides methods to get, set, and clear temporary action state.
 */
export interface ActionTempState {
  /**
   * Store a value in temporary state.
   * Values stay in game state until `clear()`.
   */
  set(key: string, value: unknown): void;

  /**
   * Retrieve a value from temporary state.
   */
  get<T>(key: string): T | undefined;

  /**
   * Clear all temporary state for this name and player.
   * Call this once the value has been used.
   */
  clear(): void;
}

export const ACTION_TEMP_KEY = '_actionTemp';

type ActionTempStore = Record<string, Record<string, Record<string, unknown>>>;

export function hasActionTemp(settings: Record<string, unknown>): boolean {
  return settings[ACTION_TEMP_KEY] !== undefined;
}

export function settingsForSeat(settings: Record<string, unknown>, seat: number | null): Record<string, unknown> {
  const { [ACTION_TEMP_KEY]: store, ...rest } = settings;
  const own = seat === null ? undefined : (store as ActionTempStore | undefined)?.[seat];
  return own === undefined ? rest : { ...rest, [ACTION_TEMP_KEY]: { [seat!]: own } };
}

/**
 * Creates a helper for keeping a value that is not an element in game state,
 * so a later step can read it, such as from one action's `execute` to a later
 * action.
 *
 * **CRITICAL**: Module-level variables (Maps, arrays, etc.) do NOT carry a
 * value between actions, because they may run in different contexts.
 * Always use this helper for temporary action state.
 *
 * Each value goes only to the seat that wrote it; other seats and spectators
 * never receive it.
 *
 * Write it only from an action's `execute` or a flow step. Never write it
 * from a candidate callback (`choices`, `elements`, `from`, `filter`): those
 * run on every question about a pick, so the write happens again each time.
 *
 * @example
 * ```typescript
 * import { actionTempState } from 'boardsmith';
 *
 * Action.create('explore')
 *   .chooseElement('room', { elementClass: Room })
 *   .execute((args, ctx) => {
 *     actionTempState(ctx, 'explore').set('roomId', args.room.id);
 *   });
 *
 * Action.create('collectLoot')
 *   .chooseElement('loot', {
 *     elements: (ctx) => {
 *       const roomId = actionTempState(ctx, 'explore').get<number>('roomId');
 *       if (roomId === undefined) return [];
 *       return ctx.game.getElementById(roomId)!.all(Equipment);
 *     },
 *   })
 *   .execute((args, ctx) => {
 *     args.loot.putInto(ctx.player.stash);
 *     actionTempState(ctx, 'explore').clear(); // Clean up
 *   });
 * ```
 *
 * @param actionName - Unique name for this action's temp state namespace
 */
export function actionTempState(ctx: ActionContext, actionName: string): ActionTempState;
export function actionTempState(game: Game, player: Player, actionName: string): ActionTempState;
export function actionTempState(
  ctxOrGame: ActionContext | Game,
  actionNameOrPlayer: string | Player,
  maybeActionName?: string
): ActionTempState {
  let game: Game;
  let playerPosition: number;
  let actionName: string;

  if (typeof actionNameOrPlayer === 'string') {
    const ctx = ctxOrGame as ActionContext;
    game = ctx.game;
    playerPosition = ctx.player.seat;
    actionName = actionNameOrPlayer;
  } else {
    game = ctxOrGame as Game;
    playerPosition = actionNameOrPlayer.seat;
    actionName = maybeActionName!;
  }

  return {
    set(key: string, value: unknown): void {
      const seats = (ownValue(game.settings, ACTION_TEMP_KEY) ?? setOwnValue(game.settings, ACTION_TEMP_KEY, {})) as ActionTempStore;
      const actions = ownValue(seats, playerPosition) ?? setOwnValue(seats, playerPosition, {});
      setOwnValue(ownValue(actions, actionName) ?? setOwnValue(actions, actionName, {}), key, value);
      stateChanged(game._ctx);
    },

    get<T>(key: string): T | undefined {
      const seats = ownValue(game.settings, ACTION_TEMP_KEY) as ActionTempStore | undefined;
      const actions = seats && ownValue(seats, playerPosition);
      const values = actions && ownValue(actions, actionName);
      return (values && ownValue(values, key)) as T | undefined;
    },

    clear(): void {
      const seats = ownValue(game.settings, ACTION_TEMP_KEY) as ActionTempStore | undefined;
      const actions = seats && ownValue(seats, playerPosition);
      if (actions) {
        delete actions[actionName];
        // Prune empty levels so an emptied store stops marking views seat-scoped.
        if (Object.keys(actions).length === 0) delete seats[playerPosition];
        if (Object.keys(seats).length === 0) delete game.settings[ACTION_TEMP_KEY];
      }
      stateChanged(game._ctx);
    },
  };
}
