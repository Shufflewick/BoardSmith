import type { Component } from 'vue';
import type { RealtimeGame } from '../realtime/index.js';
import type { InputValue } from '../realtime/protocol.js';
import type { Labels, MoveName, PanelLabels } from '../stepped/ui/seat.js';
import type { PhoneStripExtra } from './components/PlayShell.vue';
import type { PlayerColorMark } from './components/PlayersPanel.vue';
import type { PlayerPreferences } from './player-preferences.js';
import type { RealtimeControl } from './realtime/controls.js';

/** What a game of either kind may give its page. */
interface CommonUi {
  /**
   * Drawn for each seat, in its open card and, with `compact` true, in the seat strips. Given `{ seat, compact }`, and
   * in a real-time game `current`, the state the last step left.
   */
  readonly stats?: Component;
  /** Drawn for each seat across its open card, under the stats. Given `{ seat }`, and in a real-time game `current`. */
  readonly details?: Component;
  /** What `definePlayerPreferences` returns: the game's own preferences, listed in the game controls menu. */
  readonly preferences?: PlayerPreferences;
}

/** The page of a table game or a persistent world. */
export type TableUi<G> = CommonUi & {
  /** How the Action Panel words the game's moves, prompts and options. */
  readonly labels?: Labels<G>;
} & (
  | {
      /** The game's board. Without one the page shows the view's fields, and the Action Panel stays open. */
      readonly board: Component;
      /**
       * The moves the board makes whole, from starting the move to its last pick. The Action Panel opens by itself
       * while the seat is offered, or is making, any other. Every move is always in the panel, one press of Actions away.
       */
      readonly handles?: readonly MoveName<G>[];
    }
  | { readonly board?: undefined; readonly handles?: undefined }
);

/** The page of a real-time game. */
export interface RealtimeUi<State, Input extends InputValue> extends CommonUi {
  /** The game's drawing surface, a component taking `RealtimeBoardProps<State>`. */
  readonly board: Component;
  /** Every control a player has. The Action Panel shows each as a press-and-hold button, and its keys hold it too. */
  readonly controls: readonly RealtimeControl[];
  /**
   * The input to send for one step, from the controls held now or pressed since the last step, the most recently
   * pressed first. Null sends nothing.
   */
  input(active: readonly string[]): Input | null;
  /** Drawn under the seat list. Given `{ current, players }`. */
  readonly sidebar?: Component;
  /**
   * Replaces the Action Panel's control buttons. Given `{ controls, held, hold }`; hold through `hold`, so keys, panel
   * and board share one input state.
   */
  readonly actionPanel?: Component;
  /**
   * The game's touch controls, such as BoardSmith's D-pad and action button, along the bottom of the board area. They
   * stay usable while the phone player list is open, and show only while the viewer may act, so hold no display of
   * game state. Given `{ held, hold }`: hold through `hold` and draw `held`, as the board does. Place them by
   * `useHandedness()`, and the controls menu offers the player the choice of hand.
   */
  readonly touchControls?: Component;
  /**
   * Each seat's colour, seat 1 first, on its row and token. Pass the colours the board draws seats in, so the two
   * agree. Default: BoardSmith's seat palette.
   */
  readonly seatColors?: readonly string[];
  /** How each seat card shows its colour: a `'stripe'` down its edge, its `'name'` in that colour, or both. Default: none. */
  readonly playerColorMarks?: readonly PlayerColorMark[];
  /** Where the phone strip puts `stats`: `'beside'` each token, or `'below'` it so more seats fit. Default `'beside'`. */
  readonly phoneStripExtra?: PhoneStripExtra;
  /**
   * How the players panel orders seats: `'seat'`, or an explicit seat list, seats left out following in seat order.
   * Default `'seat'`.
   */
  readonly playerOrder?: 'seat' | number[];
  /**
   * A seat's out label from the latest state, such as "Fell", or null while it is in. BoardSmith crosses an out seat's
   * token in every view, outlines its card and strikes its name. Default: no seat is out.
   */
  seatOut?(seat: number, current: State): string | null;
  /** Start with the player sidebar collapsed to its rail; the player can still open it. */
  readonly sidebarStartsCollapsed?: boolean;
}

/** What `defineUi` takes for the game `G`, the type of the game or real-time game its rules export. */
export type GameUi<G> = G extends RealtimeGame<infer State, infer Input> ? RealtimeUi<State, Input> : TableUi<G>;

export type AnyTableUi = Omit<TableUi<unknown>, 'labels'> & { readonly labels?: PanelLabels };

// Kept so a page can tell a UI that went through defineUi, whose types catch a wrong name, from any other export.
const defined = new WeakSet<object>();

/**
 * A game's UI, default-exported from `src/ui/index.ts`:
 *
 *     export default defineUi<typeof game>({ board: Board, handles: ['play'] });
 */
export function defineUi<G>(ui: GameUi<G>): GameUi<G> {
  defined.add(ui);
  return ui;
}

export type UiModule = { readonly default?: unknown };

export function definedUi({ default: ui }: UiModule): object {
  if (typeof ui === 'object' && ui !== null && defined.has(ui)) return ui;
  throw new Error('src/ui/index.ts must default-export what defineUi returns, such as `export default defineUi<typeof game>({ board: Board });`.');
}
