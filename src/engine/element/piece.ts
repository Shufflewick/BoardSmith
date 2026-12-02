import { GameElement } from './game-element.js';
import { Space } from './space.js';
import type { ElementClass, ElementAttributes, ElementContext } from './types.js';
import type { Player } from '../player/player.js';
import type { Game } from './game.js';

function isSpaceClass(elementClass: ElementClass<GameElement>): boolean {
  return elementClass === Space || Object.prototype.isPrototypeOf.call(Space, elementClass);
}

export class Piece<G extends Game = any, P extends Player = any> extends GameElement<G, P> {
  constructor(ctx: Partial<ElementContext>) {
    super(ctx);
  }

  /**
   * Move this piece into another container.
   *
   * The piece is removed from its current parent and added to the destination.
   *
   * @param destination - The Space or Piece to move into
   * @param options.position - Where to insert: 'first' (top/front) or 'last' (bottom/back).
   *                           Default depends on destination's order mode.
   *
   * @example
   * ```typescript
   * // Move card to player's hand
   * card.putInto(player.hand);
   *
   * // Put on top of a stacking container (like a deck)
   * card.putInto(discardPile); // Goes on top due to 'stacking' order
   *
   * // Force position
   * card.putInto(deck, { position: 'last' }); // Bottom of deck
   * ```
   */
  putInto(destination: GameElement, options?: { position?: 'first' | 'last' }): void {
    this.moveToInternal(destination, options?.position);
  }

  /**
   * Remove this piece from play.
   *
   * The piece is moved to `game.pile`, a hidden container for removed elements.
   * Use this for captured pieces, discarded cards, or any element taken out of play.
   * The pile is saved with the game, so a reference to a removed piece still
   * finds it after an undo or a reload. No seat's view shows the pile.
   *
   * @example
   * ```typescript
   * // Remove a captured piece
   * capturedPiece.remove();
   *
   * // Remove all damage tokens from a unit
   * unit.all(DamageToken).forEach(t => t.remove());
   * ```
   */
  remove(): void {
    if (this.game.pile) {
      this.putInto(this.game.pile);
    }
  }

  /**
   * Override create to prevent creating Spaces inside Pieces
   */
  override create<T extends GameElement>(
    elementClass: ElementClass<T>,
    name: string,
    attributes?: ElementAttributes<T>
  ): T {
    if (isSpaceClass(elementClass)) {
      throw new Error(`Cannot create Space "${name}" inside Piece "${this.name}"`);
    }
    return super.create(elementClass, name, attributes);
  }
}
