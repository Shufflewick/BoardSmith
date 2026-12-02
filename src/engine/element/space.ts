import { GameElement, forEachInSubtree, reissuePlaceholders } from './game-element.js';
import { childrenChanged } from './cell-index.js';
import type { ElementJSON } from './types.js';
import type { Player } from '../player/player.js';
import type { Game } from './game.js';
import type { VisibilityMode, VisibilityState } from './visibility.js';
import { copyVisibilityState, visibilityFromMode } from './visibility.js';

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
   * drawn as a piece (#1667). Deck, Hand, HexCell and DicePool set their own.
   */
  $type: string = 'space';

  // ============================================
  // Layout Properties (for AutoUI rendering)
  // ============================================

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
   * @default 'center'
   */
  $align?: LayoutAlignment = undefined;

  // ============================================
  // Sealing (SPACE-01/D22)
  // ============================================

  /**
   * Append-only guard: when `true`, elements may still be ADDED to this
   * Space, but attempting to remove/relocate an existing child (via the
   * shared `GameElement.moveToInternal`) throws an actionable Error and
   * leaves the tree untouched. A PLAIN public field (not `_`-prefixed) so it
   * rides the generic attribute-serialization loop in
   * `GameElement.toJSON`/`resolveElementReferences` and survives every
   * restore path without a dedicated `_restore*` hook. Restore itself never
   * runs the seal check — `GameElement.fromJSON` rebuilds children via
   * `addChild`, not `moveToInternal`.
   * @default false
   */
  sealed = false;

  /**
   * Convenience for `this.sealed = true`.
   */
  seal(): void {
    this.sealed = true;
  }

  // ============================================
  // Re-parent / remove (SPACE-02/D23)
  // ============================================

  /**
   * Re-parent this Space under a new destination, reusing the shared
   * `GameElement.moveToInternal` (163-01) so the cycle guards apply exactly
   * as they do for a Piece.
   *
   * This Space's children are NOT re-parented individually — they remain
   * children of `this` (only `this._t.parent` changes).
   *
   * A sealed Space can still be re-parented: `sealed` fences REMOVAL OF A
   * CHILD from this Space (D22), not this Space's own relocation (D23) —
   * when this Space itself is moved, `oldParent` in `moveToInternal` is the
   * grandparent (not this sealed Space), so the D22 guard is correctly inert
   * here.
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

  // ============================================
  // Internal State
  // ============================================

  /** Visibility mode for contents (not the space itself) */
  private _zoneVisibility?: VisibilityState = undefined;

  // ============================================
  // Serialization (SEC-01/F1/F7)
  // ============================================

  /**
   * Serialize this Space, including zone visibility for its contents.
   * Mirrors GameElement's `_visibility?.explicit` special case exactly:
   * only explicitly-set zone visibility is emitted (the class default set in
   * a constructor, e.g. Deck's `contentsHidden()`, is naturally re-applied
   * when a restored instance re-runs its own constructor via
   * `GameElement.fromJSON`'s `new ElementClass(ctx)` — but any divergence
   * from that default, or a runtime change via `contentsHidden()` etc, MUST
   * round-trip explicitly since the class default cannot reproduce it).
   */
  override toJSON(): ElementJSON {
    const json = super.toJSON();
    if (this._zoneVisibility?.explicit) {
      // Emit a COPY — `addZoneVisibleTo`/`hideContentsFrom` mutate
      // `_zoneVisibility` in place, and a snapshot/checkpoint sharing the
      // live object would be retroactively corrupted by later mutations (CR-02).
      json.zoneVisibility = copyVisibilityState(this._zoneVisibility);
    }
    return json;
  }

  /**
   * Internal restore hook for `GameElement.fromJSON` (SEC-01/F1/F7). Not
   * part of the public API — `_zoneVisibility` stays private; this is the
   * scoped cross-class accessor (mirrors the codebase's `_t` convention for
   * framework-internal, cross-class state) that lets the base class restore
   * it without widening Space's public surface.
   */
  _restoreZoneVisibility(state: VisibilityState): void {
    // Adopt a COPY so the restored Space never shares mutable state with the
    // snapshot it was restored from (CR-02) — a retained checkpoint may be
    // restored again, so in-place mutations must never reach it.
    this._zoneVisibility = copyVisibilityState(state);
  }

  // ============================================
  // Zone Visibility Configuration
  // ============================================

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
    if (!this._zoneVisibility) {
      this._zoneVisibility = { mode: 'all', explicit: true };
    }
    this._zoneVisibility.addPlayers = Array.from(
      new Set([...(this._zoneVisibility.addPlayers ?? []), ...positions])
    );
    const exceptPlayers = this._zoneVisibility.exceptPlayers?.filter((seat) => !positions.includes(seat));
    if (exceptPlayers) this._zoneVisibility.exceptPlayers = exceptPlayers;
  }

  /**
   * Set players who cannot see contents (with 'all' mode).
   * For one seat, the later of `hideContentsFrom` and `addZoneVisibleTo` wins.
   */
  hideContentsFrom(...players: (P | number)[]): void {
    if (!this._zoneVisibility) {
      this._zoneVisibility = { mode: 'all', explicit: true };
    }
    const positions = players.map((p) => (typeof p === 'number' ? p : p.seat));
    this._zoneVisibility.exceptPlayers = Array.from(
      new Set([...(this._zoneVisibility.exceptPlayers ?? []), ...positions])
    );
    const addPlayers = this._zoneVisibility.addPlayers?.filter((seat) => !positions.includes(seat));
    if (addPlayers) this._zoneVisibility.addPlayers = addPlayers;
  }

  // ============================================
  // Shuffle
  // ============================================

  /**
   * Randomly reorder the children of this space.
   *
   * Uses the game's seeded random number generator for deterministic shuffling
   * (same seed = same shuffle order). Typically used on decks during setup.
   *
   * Shuffling clears the own visibility (`addVisibleTo`, `showToAll`,
   * `showOnlyTo`, and the rest `clearVisibility()` clears) of every element
   * below this space, so nobody can follow a card through the shuffle (#962).
   * The space's own visibility and its zone visibility are unchanged. Re-apply
   * a grant after shuffling to keep a card revealed.
   *
   * It also reissues every placeholder id a seat knows those elements by, so
   * no seat can follow a face-down card through the shuffle by its id (#715).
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

  /**
   * Internal shuffle method called by command executor
   */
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

    // Fisher-Yates shuffle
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
