import { inject, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { GameState } from '../../client/types.js';
import type { BoardActionController } from './useActionController.js';
import type { TurnDeadline } from './useTurnDeadline.js';

/** One player as the shell knows them. */
export interface GameContextPlayer {
  name: string;
  seat: number;
  [key: string]: unknown;
}

/** Which element ids a time-travel step added, removed or changed. */
export interface TimeTravelDiff {
  added: number[];
  removed: number[];
  changed: number[];
}

/**
 * The part of the context both a table's shell and a world's shell publish.
 *
 * A world has a seat, an element tree, an action list and an action controller,
 * but no `GameState`: no flow, no turn, no per-action snapshot, and so no
 * time-travel diff. Those fields are on {@link GameContext} only.
 */
export interface PlayContext {
  /** The game's own player view — what a board component renders. */
  gameView: ComputedRef<unknown>;
  /** Every player at the table. */
  players: ComputedRef<GameContextPlayer[]>;
  /** The viewing player, or undefined for a spectator. */
  myPlayer: ComputedRef<GameContextPlayer | undefined>;
  /** The viewer's seat; -1 before a seat is assigned (spectator). */
  playerSeat: Ref<number>;
  /**
   * Whether the viewer may act right now. False while {@link isViewingHistory}
   * is true, exactly as the board's `isMyTurn` prop is, so a component under the
   * board never offers a control the action controller would refuse.
   */
  isMyTurn: Ref<boolean> | ComputedRef<boolean>;
  /**
   * True while the debug panel shows a historical position: `gameView` is that
   * position, and nothing commits to the live game. A world has no history, so
   * it is always false there.
   */
  isViewingHistory: Ref<boolean> | ComputedRef<boolean>;
  /** Action names available to the viewer this step. Empty while {@link isViewingHistory} is true. */
  availableActions: ComputedRef<string[]>;
  /**
   * The action controller, the one write path for taking an action. It has no execute: a board
   * starts an action, so the panel shows it.
   */
  actionController: BoardActionController;
  /** The presentation overlay, if the host supplied one. */
  presentation: Ref<unknown>;
  /** Element id the debug panel is highlighting, or null. */
  debugHighlight: Ref<number | null>;
}

/**
 * Everything `GameShell` provides: the shared context plus the fields only a
 * table has. Every field is reactive; read `.value` as usual.
 */
export interface GameContext extends PlayContext {
  /** The whole server state for this seat, or null before the first frame. */
  gameState: Ref<GameState | null>;
  /**
   * Every seat that has to act right now, the viewer's own included: the one
   * seat of a turn-based step, or every seat a simultaneous step is still
   * waiting on (a seat leaves the list when it commits). Empty when nobody is
   * due. The shell's players panel, its Action Panel and its screen-reader
   * announcements read this same list, so a custom UI that shows who is acting
   * from it agrees with them. It stays LIVE during time travel, as the players
   * panel does: history changes the board, not whose move it is. So outside
   * history `isMyTurn` is `dueSeats.includes(playerSeat)`, and during it
   * `isMyTurn` is false. A world has no turn, so this is a table-only field.
   */
  dueSeats: ComputedRef<number[]>;
  /** What a time-travel step changed, or null when not time travelling. */
  timeTravelDiff: Ref<TimeTravelDiff | null>;
  /** Issue a host op (dev/debug surfaces). A world has no host ops, so this is a table-only field. */
  platformRequest: (op: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /**
   * The host's deadline for the current step, or null when the host has set
   * none. `remainingMs` is measured on the host's clock, floors at zero and
   * updates while there is time left. The host closes the step at zero; a UI
   * draws the countdown and never disables actions on its own.
   */
  turnDeadline: ComputedRef<TurnDeadline | null>;
}

export const PLAY_CONTEXT_KEY_NAMES = [
  'gameView', 'players', 'myPlayer', 'playerSeat', 'isMyTurn', 'isViewingHistory', 'availableActions',
  'actionController', 'presentation', 'debugHighlight',
] as const satisfies readonly (keyof PlayContext)[];

/** One typed key per field of {@link GameContext}. */
export const GAME_CONTEXT_KEYS: { [K in keyof GameContext]: InjectionKey<GameContext[K]> } = {
  gameState: Symbol('bs:gameState'),
  dueSeats: Symbol('bs:dueSeats'),
  gameView: Symbol('bs:gameView'),
  players: Symbol('bs:players'),
  myPlayer: Symbol('bs:myPlayer'),
  playerSeat: Symbol('bs:playerSeat'),
  isMyTurn: Symbol('bs:isMyTurn'),
  isViewingHistory: Symbol('bs:isViewingHistory'),
  availableActions: Symbol('bs:availableActions'),
  actionController: Symbol('bs:actionController'),
  timeTravelDiff: Symbol('bs:timeTravelDiff'),
  platformRequest: Symbol('bs:platformRequest'),
  presentation: Symbol('bs:presentation'),
  debugHighlight: Symbol('bs:debugHighlight'),
  turnDeadline: Symbol('bs:turnDeadline'),
};

export function gameContextProvisions(context: GameContext): Array<readonly [InjectionKey<unknown>, unknown]> {
  return (Object.keys(GAME_CONTEXT_KEYS) as Array<keyof GameContext>).map(
    (key) => [GAME_CONTEXT_KEYS[key] as InjectionKey<unknown>, context[key]] as const,
  );
}

// Table-only keys stay unprovided, not null, so useGameContext names them instead of reading as a game not yet started.
export function playContextProvisions(context: PlayContext): Array<readonly [InjectionKey<unknown>, unknown]> {
  return PLAY_CONTEXT_KEY_NAMES.map(
    (key) => [GAME_CONTEXT_KEYS[key] as InjectionKey<unknown>, context[key]] as const,
  );
}

function injectContext<K extends keyof GameContext>(keys: readonly K[]): { context: Pick<GameContext, K>; missing: K[] } {
  const context = {} as Pick<GameContext, K>;
  const missing: K[] = [];
  for (const key of keys) {
    const value = inject(GAME_CONTEXT_KEYS[key] as InjectionKey<unknown>, undefined);
    if (value === undefined) missing.push(key);
    (context as Record<string, unknown>)[key] = value;
  }
  return { context, missing };
}

const ALL_CONTEXT_KEY_NAMES = Object.keys(GAME_CONTEXT_KEYS) as Array<keyof GameContext>;

const TEST_CONTEXT_ADVICE =
  `  In a test, mount the component with renderAsSeat, or pass tableShellContext(...).provide ` +
  `(both from boardsmith/testing) as the mount's global.provide.`;

function missingContextMessage(missing: readonly string[]): string {
  const shared: readonly string[] = PLAY_CONTEXT_KEY_NAMES;
  if (missing.every((field) => !shared.includes(field))) {
    return (
      `useGameContext() reads a table's whole game context, and this component is inside a world's shell, ` +
      `which never provides a table's own fields (missing: ${missing.join(', ')}).\n` +
      `  A component that renders in a world reads the shared half with usePlayContext(), ` +
      `and the world itself with useWorld().`
    );
  }
  return (
    `useGameContext() found no GameShell above this component (missing: ${missing.join(', ')}).\n` +
    `  The game context is published by GameShell, so a component that reads it must be ` +
    `rendered inside one: as a board component, a custom UI, or an overlay.\n` +
    TEST_CONTEXT_ADVICE
  );
}

/**
 * Read the half of the context both shells publish: a table's `GameShell` and
 * a world's shell alike.
 *
 * For a component that renders in both, such as a panel a game shares between
 * its table and its world, or one that only needs the seat and the action
 * controller. Throws when neither shell is above this component.
 *
 * @example
 * ```typescript
 * const { playerSeat, isMyTurn, actionController } = usePlayContext();
 * ```
 */
export function usePlayContext(): PlayContext {
  const { context, missing } = injectContext(PLAY_CONTEXT_KEY_NAMES);
  if (missing.length > 0) {
    throw new Error(
      `usePlayContext() found no shell above this component (missing: ${missing.join(', ')}).\n` +
      `  The play context is published by a table's GameShell and by a world's shell, so a component ` +
      `that reads it must be rendered inside one.\n` +
      TEST_CONTEXT_ADVICE,
    );
  }
  return context;
}

/**
 * Read a table's whole game context inside a `GameShell`.
 *
 * Throws when there is no shell above this component, which is the only honest
 * answer: every field would be `undefined`, and the first `.value` read would
 * fail somewhere far from the cause. Throws inside a world's shell too, which
 * has no table fields; a component that renders there reads
 * {@link usePlayContext} instead.
 *
 * @example
 * ```typescript
 * const { gameView, playerSeat, actionController } = useGameContext();
 * ```
 */
export function useGameContext(): GameContext {
  const { context, missing } = injectContext(ALL_CONTEXT_KEY_NAMES);
  if (missing.length > 0) throw new Error(missingContextMessage(missing));
  return context;
}

/**
 * Read a table's whole context if there is one, or `undefined` anywhere else:
 * outside any shell, and inside a world's shell, which has no table fields.
 * It never throws.
 *
 * For a component that legitimately renders both inside and outside a table.
 * Prefer {@link useGameContext} otherwise — a component that needs the context
 * should say so by failing.
 */
export function tryUseGameContext(): GameContext | undefined {
  const { context, missing } = injectContext(ALL_CONTEXT_KEY_NAMES);
  return missing.length > 0 ? undefined : context;
}

/**
 * The viewing seat as a plain number, for a renderer that only ever reads it.
 * `0` outside a shell.
 */
export function injectPlayerSeat(): number {
  const seat = inject(GAME_CONTEXT_KEYS.playerSeat, undefined);
  return seat?.value ?? 0;
}
