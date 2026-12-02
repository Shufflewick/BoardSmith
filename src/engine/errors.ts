import { devWarn } from '../utils/dev.js';

/**
 * Engine errors whose message is written for the person who will read it.
 *
 * The action boundary never puts an arbitrary throw on the wire: it logs it
 * where the game runs and sends a generic sentence instead. An error that
 * extends this class has its message passed through.
 *
 * Games may extend it too, for a throw whose message they wrote for a reader:
 * a rules violation, a structural invariant, a refusal the player can act on.
 * A plain `Error` is sanitized, which is the right default.
 *
 * The bar for extending it: the message must name what to do next, and must
 * never contain a stack trace, a file path, an internal identifier, or the
 * text of an exception the author did not write.
 */
export class PlayerFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlayerFacingError';
  }
}

/**
 * Thrown by a game's `execute()` to say: this move is legal, and I cannot
 * resolve it from the information state I have been given.
 *
 * A bot's search sandbox is rebuilt from its own seat's redacted view, and a
 * move's `execute()` often needs the state redaction removed. Throw this
 * rather than fabricate that state: the move is dropped from the search as
 * unexpandable, nothing is logged, and no value is invented.
 *
 * It is not a general "this failed" signal. In an authoritative game the state
 * is all there, so reaching this is itself a bug and it reports like any other
 * failed action.
 *
 * @example
 * ```typescript
 * .execute((args, ctx) => {
 *   const map = ctx.game.mapSeed;
 *   if (map === undefined) {
 *     throw new NotSimulableError('travel needs the map, which this seat cannot see');
 *   }
 *   // ... resolve the move for real
 * })
 * ```
 */
export class NotSimulableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotSimulableError';
  }
}

/**
 * Why a copy of the game was not told an attribute.
 *
 * These are different facts and an author chasing one must not be sent looking
 * for another:
 *
 * - `'attribute-whitelist'` - the element itself is visible, but
 *   `static visibleAttributes` kept this attribute from a non-owner.
 * - `'hidden-element'` - the whole element is a placeholder. The seat
 *   cannot see the element (`showOnlyTo` / `hideFrom` / a hidden, count-only
 *   or owner-only zone), so it was serialized with no game attributes at all.
 *   Nothing the game can declare on the class widens this: the fix, when a
 *   fact is meant to be public, is to stop hiding the element.
 * - `'game-root'` - the game root's own `static visibleAttributes`
 *   withheld the field from this seat.
 */
export type RedactionReason = 'attribute-whitelist' | 'hidden-element' | 'game-root';

const REDACTION_CAUSE: Record<RedactionReason, (className: string) => string> = {
  'attribute-whitelist': (className) =>
    `${className}.visibleAttributes withheld it when this game state was serialized for another seat`,
  'hidden-element': (className) =>
    `this ${className} is a hidden placeholder: the seat this game state was serialized for ` +
    `cannot see the element, so it was sent with none of its game attributes`,
  'game-root': (className) =>
    `${className}.visibleAttributes withheld this root field when the game state was ` +
    `serialized for this seat`,
};

/**
 * Thrown when game code reads an attribute this copy of the game was never told.
 *
 * `static visibleAttributes` withholds an attribute from every seat but its
 * owner, a hidden element is replaced by a placeholder that carries none of
 * its game attributes, and a snapshot taken `forSeat` carries either
 * redaction. A withheld attribute holds no value, not its class-field
 * default, and reading it throws this.
 *
 * Ask {@link GameElement.isAttributeRedacted} (or read
 * {@link GameElement.redactedAttributes}) before reading an attribute a rule
 * may have to evaluate inside a bot's search sandbox.
 *
 * It extends {@link NotSimulableError}: move enumeration drops the action,
 * `execute()` drops the move, and nothing is logged per rollout. In an
 * authoritative game nothing is ever redacted, so this can never fire there.
 */
export class RedactedAttributeError extends NotSimulableError {
  constructor(
    readonly attribute: string,
    readonly className: string,
    readonly elementId: number,
    readonly reason: RedactionReason,
  ) {
    super(
      `"${attribute}" on ${className} #${elementId} is not known here. ` +
      REDACTION_CAUSE[reason](className) +
      `. This copy holds no value for it: not a default, nothing.\n\n` +
      `  Ask first: element.isAttributeRedacted('${attribute}') says whether this copy knows it, ` +
      `and element.redactedAttributes lists everything withheld.\n` +
      `  A rule that runs inside a bot's search (an action's condition, choices, disabled or validate) ` +
      `must treat a withheld attribute as unknown rather than assume a value — the move is then dropped ` +
      `from the search instead of being scored against a world that was made up.`
    );
    this.name = 'RedactedAttributeError';
  }
}

export function warnNoMoveFromWhatThisCopyKnows(actionName: string, seat: number, error: NotSimulableError): void {
  devWarn(
    `redacted-enumeration-skip:${actionName}:${seat}`,
    `Action "${actionName}" gave seat ${seat} no move because a rule it runs read information ` +
      `this copy of the game does not have: ${error.message.split('\n')[0]} ` +
      `This is expected inside a bot's search sandbox for a seat other than its own. If this ` +
      `action should be searchable there, derive its condition, choices, disabled and validate ` +
      `from public information, or check element.isAttributeRedacted(key) before reading.`,
  );
}

export function orNoMoveWhenWithheld<T>(
  actionName: string,
  seat: number,
  check: () => T,
  noMove: (error: RedactedAttributeError) => T,
): T {
  try {
    return check();
  } catch (error) {
    if (!(error instanceof RedactedAttributeError)) throw error;
    warnNoMoveFromWhatThisCopyKnows(actionName, seat, error);
    return noMove(error);
  }
}

/**
 * Thrown by `enumerateLegalMoves` when one action has more moves than
 * enumeration will build. An action's moves are the product of its
 * selections, so a few listable selections in a row can hold billions of
 * moves; enumeration stops at its budget rather than build them, and says so
 * rather than return a list that is not all of them. Catch it to drive that
 * action another way, such as picking each selection at random. The budget
 * counts a multiSelect's combinations like any other values.
 */
export class MoveListTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoveListTooLargeError';
  }
}

// Its own class so the world engine recognises it by type, not by its message (#793).
export class StaleAllocationStampError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleAllocationStampError';
  }
}
