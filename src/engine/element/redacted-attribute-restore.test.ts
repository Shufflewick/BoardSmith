import { describe, it, expect, beforeEach } from 'vitest';
import { Game, Player, Piece, type GameOptions } from '../index.js';
import { RedactedAttributeError } from '../errors.js';

// A restore must be built with the id key its state was minted under (#447).
const ID_KEY = '0000000000000002';

class SecretPlayer extends Player<TestGame, SecretPlayer> {
  static override visibleAttributes = ['publicScore'];
  publicScore = 0;
  loc = 0;
  inv: number[] = [];
}

class SecretPiece extends Piece<TestGame> {
  static override visibleAttributes = ['publicField'];
  publicField = 'public';
  charges = 3;
  armed?: true;
}

class OpenPiece extends Piece<TestGame> {
  tokens = 0;
}

class TestGame extends Game<TestGame, SecretPlayer> {
  static override PlayerClass = SecretPlayer;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([SecretPiece, OpenPiece]);
  }
}

function restoreForSeat(game: TestGame, seat: number | null): TestGame {
  const restored = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
  restored.loadSerializedState(game.toJSONForPlayer(seat));
  return restored;
}

describe('#19 finding 1: a withheld attribute restores as unknown, not as its class default', () => {
  let game: TestGame;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
    game.getPlayer(1)!.loc = 11;
    game.getPlayer(1)!.inv = [7, 2];
    game.getPlayer(2)!.loc = 22;
    game.getPlayer(2)!.inv = [9, 1];
    game.getPlayer(2)!.publicScore = 5;
  });

  it('does not hand back the class default for an opponent\'s withheld attribute', () => {
    const restored = restoreForSeat(game, 1);
    const opponent = restored.getPlayer(2)!;

    expect(opponent.isAttributeRedacted('loc')).toBe(true);
    expect(opponent.isAttributeRedacted('inv')).toBe(true);
    expect(() => opponent.loc).toThrow(RedactedAttributeError);
    expect(() => opponent.inv).toThrow(RedactedAttributeError);
  });

  it('names the attribute, the element and what to do instead', () => {
    const restored = restoreForSeat(game, 1);
    let message = '';
    try {
      void restored.getPlayer(2)!.loc;
    } catch (e) {
      message = (e as Error).message;
    }

    expect(message).toContain('loc');
    expect(message).toContain('SecretPlayer');
    expect(message).toContain('visibleAttributes');
    expect(message).toContain('isAttributeRedacted');
  });

  it('lists the withheld attributes so a game can ask before it reads', () => {
    const restored = restoreForSeat(game, 1);

    expect([...restored.getPlayer(2)!.redactedAttributes].sort()).toEqual(['inv', 'loc']);
    expect(restored.getPlayer(1)!.redactedAttributes).toEqual([]);
  });

  it('leaves the viewing seat\'s own attributes readable and correct', () => {
    const restored = restoreForSeat(game, 1);
    const self = restored.getPlayer(1)!;

    expect(self.loc).toBe(11);
    expect(self.inv).toEqual([7, 2]);
    expect(self.isAttributeRedacted('loc')).toBe(false);
  });

  it('leaves whitelisted attributes of an opponent readable', () => {
    const restored = restoreForSeat(game, 1);
    const opponent = restored.getPlayer(2)!;

    expect(opponent.seat).toBe(2);
    expect(opponent.publicScore).toBe(5);
    expect(opponent.isAttributeRedacted('publicScore')).toBe(false);
  });

  it('applies to any element with visibleAttributes, not just Player', () => {
    const piece = game.create(SecretPiece, 'p1', { charges: 9 });
    piece.player = game.getPlayer(2)!;

    const restored = restoreForSeat(game, 1);
    const restoredPiece = restored.first(SecretPiece, 'p1')!;

    expect(restoredPiece.publicField).toBe('public');
    expect(() => restoredPiece.charges).toThrow(RedactedAttributeError);
  });

  it('gives a spectator the most restrictive view', () => {
    const restored = restoreForSeat(game, null);

    expect(() => restored.getPlayer(1)!.loc).toThrow(RedactedAttributeError);
    expect(() => restored.getPlayer(2)!.loc).toThrow(RedactedAttributeError);
  });

  it('survives re-serialization, which is how an MCTS descendant clone is built', () => {
    // cloneSearchGame re-serializes a redacted sandbox with toJSON, so the redaction must ride along.
    const sandbox = restoreForSeat(game, 1);
    const clone = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
    clone.loadSerializedState(sandbox.toJSON());

    expect(clone.getPlayer(2)!.isAttributeRedacted('loc')).toBe(true);
    expect(() => clone.getPlayer(2)!.loc).toThrow(RedactedAttributeError);
    expect(clone.getPlayer(1)!.loc).toBe(11);
  });

  it('never emits a withheld attribute when a redacted game is re-serialized', () => {
    const sandbox = restoreForSeat(game, 1);
    const json = sandbox.toJSON();
    const opponentJson = json.children!.find(
      (c) => c.className === 'SecretPlayer' && c.attributes.seat === 2,
    )!;

    expect(opponentJson.attributes.loc).toBeUndefined();
    expect(opponentJson.attributes.inv).toBeUndefined();
    expect([...(opponentJson.redacted as readonly string[])].sort()).toEqual(['inv', 'loc']);
  });

  it('a write makes the attribute known again: the sandbox can move an opponent it learns about', () => {
    const restored = restoreForSeat(game, 1);
    const opponent = restored.getPlayer(2)!;

    opponent.loc = 4;

    expect(opponent.loc).toBe(4);
    expect(opponent.isAttributeRedacted('loc')).toBe(false);
    expect(restored.toJSON().children!.find(
      (c) => c.className === 'SecretPlayer' && c.attributes.seat === 2,
    )!.attributes.loc).toBe(4);
  });

  it('a write of undefined stays known through re-serialization, so a search clone plays the move its sandbox played (#2011)', () => {
    const piece = game.create(SecretPiece, 'p1', { armed: true });
    piece.player = game.getPlayer(2)!;
    const sandbox = restoreForSeat(game, 1);
    const sandboxPiece = sandbox.first(SecretPiece, 'p1')!;
    expect(sandboxPiece.isAttributeRedacted('armed')).toBe(true);
    sandboxPiece.armed = undefined;

    const clone = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
    clone.loadSerializedState(sandbox.toJSON());
    const clonedPiece = clone.first(SecretPiece, 'p1')!;

    expect(clonedPiece.isAttributeRedacted('armed')).toBe(false);
    expect(clonedPiece.armed).toBeUndefined();
    expect(clonedPiece.isAttributeRedacted('charges')).toBe(true);
  });

  it('does not redact an element whose class declares no visibleAttributes', () => {
    game.create(OpenPiece, 'open', { tokens: 4 });

    const restored = restoreForSeat(game, 1);

    expect(restored.first(OpenPiece, 'open')!.tokens).toBe(4);
  });
});
