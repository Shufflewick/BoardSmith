import { GameElement, forEachInSubtree, reissuePlaceholders } from './game-element.js';
import { childrenChanged } from './cell-index.js';
import type { ElementJSON } from './types.js';
import type { Player } from '../player/player.js';
import type { Game } from './game.js';
import type { VisibilityMode, VisibilityState } from './visibility.js';
import { copyVisibilityState, grantSeats, hideSeats, visibilityFromMode } from './visibility.js';

/**
 * Layout direction for Space children
 */
export type LayoutDirection = 'horizontal' | 'vertical';

/**
 * Alignment options for Space children
 */
export type LayoutAlignment = 'start' | 'center' | 'end' | 'stretch';

/**
 * Container element for game components. Spaces represent fixed locations
 * on the board where pieces can be placed.
 *
 * Use Space (or subclasses like Deck, Hand) for:
 * - Board regions (play areas, scoring zones)
 * - Card containers (decks, discard piles, hands)
 * - Any fixed location that holds other elements
 *
 * **Key features:**
 * - Zone visibility: Control who sees contents via `contentsHidden()`, `contentsVisibleToOwner()`
 * - Shuffle: Randomize children order via `shuffle()`
 * - Layout: Configure visual arrangement via `$direction`, `$overlap`, `$fan`
 *
 * @example
 * ```typescript
 * // Create a deck with hidden contents
 * const deck = game.create(Deck, 'draw-pile');
 * deck.contentsHidden();
 * deck.shuffle();
 *
 * // Create a player's hand visible only to owner
 * const hand = game.create(Hand, 'hand', { player });
 * hand.contentsVisibleToOwner();
 * ```
 *
 * @typeParam G - The Game subclass type
 * @typeParam P - The Player subclass type
 */
export class Space<G extends Game = any, P extends Player = any> extends GameElement<G, P> {
  /**
   * System property that marks a space for AutoUI, so an empty one is not
   * drawn as a piece. Deck, Hand, HexCell and DicePool set their own.
   */
  $type: string = 'space';

  /**
   * Layout direction for children
   * @default 'horizontal'
   */
  $direction?: LayoutDirection = undefined;

  /**
   * Gap between children (CSS value like '8px' or '0.5rem')
   */
  $gap?: string = undefined;

  /**
   * Overlap ratio for stacked elements (0-1)
   * 0 = no overlap, 0.5 = 50% overlap, 0.9 = 90% overlap (deck-like)
   */
  $overlap?: number = undefined;

  /**
   * Whether to fan children (like a hand of cards)
   * When true, children are rotated around a central point
   */
  $fan?: boolean = undefined;

  /**
   * Fan angle in degrees for the entire spread
   * @default 30
   */
  $fanAngle?: number = undefined;

  /**
   * Alignment of children within the space
   * @default 'start'
   */
  $align?: LayoutAlignment = undefined;

  /**
   * Append-only guard: when `true`, elements may still be added to this Space,
   * but removing or moving an existing child out of it throws and leaves the
   * tree untouched. Survives serialization and every restore.
   * @default false
   */
  sealed = false;

  /**
   * Convenience for `this.sealed = true`.
   */
  seal(): void {
    this.sealed = true;
  }

  /**
   * Re-parent this Space under a new destination, with the same cycle guards
   * as moving a Piece. Its children stay its children.
   *
   * A sealed Space can still be re-parented: `sealed` only stops a child
   * leaving it.
   */
  reparent(destination: GameElement, position?: 'first' | 'last'): void {
    this.moveToInternal(destination, position);
  }

  /**
   * Remove this Space from play, moving it to `game.pile` (mirrors
   * `Piece.remove()`). Its children ride along unchanged.
   */
  remove(): void {
    if (this.game.pile) {
      this.reparent(this.game.pile);
    }
  }

  private _zoneVisibility?: VisibilityState = undefined;

  /**
   * Serialize this Space, including zone visibility for its contents. Only
   * explicitly set zone visibility is written; a default the class constructor
   * sets (e.g. Deck's `contentsHidden()`) is re-applied when the restored
   * instance is constructed.
   */
  override toJSON(): ElementJSON {
    const json = super.toJSON();
    if (this._zoneVisibility?.explicit) {
      json.zoneVisibility = copyVisibilityState(this._zoneVisibility);
    }
    return json;
  }

  /** Internal restore hook for `GameElement.fromJSON`. Not public API. */
  _restoreZoneVisibility(state: VisibilityState): void {
    // A copy: a retained checkpoint may be restored again, so in-place changes must never reach it.
    this._zoneVisibility = copyVisibilityState(state);
  }

  /**
   * Set the visibility mode for this zone's contents (not the zone itself)
   * Children will inherit this unless they explicitly override
   */
  setZoneVisibility(mode: VisibilityMode): void {
    this._zoneVisibility = visibilityFromMode(mode);
  }

  /**
   * Get the zone visibility (for children to inherit)
   */
  getZoneVisibility(): VisibilityState | undefined {
    return this._zoneVisibility;
  }

  /**
   * Make contents visible to all players (default)
   */
  contentsVisible(): void {
    this.setZoneVisibility('all');
  }

  /**
   * Make contents visible only to the owner of this space
   */
  contentsVisibleToOwner(): void {
    this.setZoneVisibility('owner');
  }

  /**
   * Make contents hidden from all players
   */
  contentsHidden(): void {
    this.setZoneVisibility('hidden');
  }

  /**
   * Make contents show only count (e.g., opponent's hand size)
   */
  contentsCountOnly(): void {
    this.setZoneVisibility('count-only');
  }

  /**
   * Add specific players who can see contents (beyond zone default).
   * For one seat, the later of `hideContentsFrom` and `addZoneVisibleTo` wins.
   */
  addZoneVisibleTo(...players: (P | number)[]): void {
    const positions = players.map((p) => (typeof p === 'number' ? p : p.seat));
    this._zoneVisibility = grantSeats(this._zoneVisibility ?? { mode: 'all', explicit: true }, positions);
  }

  /**
   * Set players who cannot see contents (with 'all' mode).
   * For one seat, the later of `hideContentsFrom` and `addZoneVisibleTo` wins.
   */
  hideContentsFrom(...players: (P | number)[]): void {
    const positions = players.map((p) => (typeof p === 'number' ? p : p.seat));
    this._zoneVisibility = hideSeats(this._zoneVisibility ?? { mode: 'all', explicit: true }, positions);
  }

  /**
   * Randomly reorder the children of this space.
   *
   * Uses the game's seeded random number generator for deterministic shuffling
   * (same seed = same shuffle order). Typically used on decks during setup.
   *
   * Shuffling clears the own visibility (`addVisibleTo`, `showToAll`,
   * `showOnlyTo`, and the rest `clearVisibility()` clears) of every element
   * below this space, so nobody can follow a card through the shuffle.
   * The space's own visibility and its zone visibility are unchanged. Re-apply
   * a grant after shuffling to keep a card revealed.
   *
   * It also reissues every placeholder id a seat knows those elements by, so
   * no seat can follow a face-down card through the shuffle by its id.
   *
   * @example
   * ```typescript
   * // Shuffle the deck during game setup
   * deck.shuffle();
   *
   * // Create and shuffle a deck
   * for (const cardData of CARDS) {
   *   deck.create(Card, cardData.name, cardData);
   * }
   * deck.shuffle();
   * ```
   */
  shuffle(): void {
    this.shuffleInternal();
  }

  /** Same as `shuffle()`. */
  shuffleInternal(): void {
    const random = this._ctx.random;
    if (!random) {
      throw new Error(
        'Space.shuffleInternal(): no seeded random number generator is reachable. ' +
        'This Space is not attached to a Game (or its context is missing `random`), so ' +
        'there is no seeded rng to shuffle deterministically. Fix: construct this element ' +
        'via a Game so it inherits the seeded rng from `Game._ctx.random`, or ensure the ' +
        'element tree is connected to a Game before calling shuffle().'
      );
    }

    for (let i = this._t.children.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [this._t.children[i], this._t.children[j]] = [
        this._t.children[j],
        this._t.children[i],
      ];
    }
    reissuePlaceholders(this);
    // Grants below too: one on anything inside a moved card would show where the card went.
    for (const child of this._t.children) {
      forEachInSubtree(child, (element) => {
        if (element._visibility === undefined) return;
        element.clearVisibility();
      });
    }
    childrenChanged(this);
  }
}
