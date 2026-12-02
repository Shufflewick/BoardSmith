import { describe, it, expect, beforeEach } from 'vitest';
import { Game, Player, Piece, Space } from '../index.js';
import type { ElementJSON } from '../index.js';

// A restore must be built with the id key its state was minted under (#447).
const ID_KEY = '0000000000000004';

class Gps extends Piece<TestGame> {}

class Character extends Space<TestGame> {
  static override seatAttributes = {
    coordinates: (character: Character) =>
      character.first(Gps) ? character.cell : undefined,
  };

  cell = 'AB-2';
}

class SharedBoard extends Space<TestGame> {
  static override seatAttributes = {
    seatEcho: (_board: SharedBoard, seat: number | null) => `seat:${seat ?? 'spectator'}`,
  };
}

class Throwing extends Piece<TestGame> {
  static override seatAttributes = {
    boom: (): unknown => {
      throw new Error('derivation blew up');
    },
  };
}

class Unserializable extends Piece<TestGame> {
  static override seatAttributes = {
    callback: () => ({ nested: () => 'not JSON' }),
  };
}

class Colliding extends Piece<TestGame> {
  static override seatAttributes = {
    stored: () => 'derived',
  };

  stored = 'written to the element';
}

class Whitelisted extends Space<TestGame> {
  static override visibleAttributes = ['shown'];
  static override seatAttributes = { derived: () => 'computed' };
  shown = 'public';
  hidden = 'secret';
}

class Reserved extends Piece<TestGame> {
  static override seatAttributes = { name: () => 'renamed' };
}

class Tinted extends Piece<TestGame> {
  static override seatAttributes = { color: () => 'blue' };
}

class TestGame extends Game<TestGame, Player> {
  constructor(options: ConstructorParameters<typeof Game>[0]) {
    super(options);
    this.registerElements([
      Gps, Character, SharedBoard, Throwing, Unserializable, Colliding, Whitelisted, Reserved, Tinted,
    ]);
  }
}

function findByName(children: ElementJSON[] | undefined, name: string): ElementJSON {
  const found = children?.find((child) => child.name === name);
  if (!found) throw new Error(`no serialized node named ${name}`);
  return found;
}

describe('static seatAttributes (#269)', () => {
  let game: TestGame;
  let character: Character;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
    character = game.create(Character, 'hero');
    character.player = game.getPlayer(1)!;
    character.create(Gps, 'gps');
  });

  it('computes the attribute for the receiving seat', () => {
    const view = game.toJSONForPlayer(1);
    expect(findByName(view.children, 'hero').attributes.coordinates).toBe('AB-2');
  });

  it('drops the value the moment the gate is removed by an outside path', () => {
    expect(findByName(game.toJSONForPlayer(1).children, 'hero').attributes.coordinates).toBe('AB-2');

    game.first(Gps)!.remove();

    expect(findByName(game.toJSONForPlayer(1).children, 'hero').attributes.coordinates).toBeUndefined();
  });

  it('never stores the derived value', () => {
    game.toJSONForPlayer(1);
    expect(Object.prototype.hasOwnProperty.call(character, 'coordinates')).toBe(false);
    expect(findByName(game.toJSON().children, 'hero').attributes.coordinates).toBeUndefined();
  });

  it('answers each seat separately, including inside a batched projection', () => {
    const board = game.create(SharedBoard, 'board');
    expect(board).toBeDefined();
    const [one, two, spectator] = game.toJSONForPlayers([1, 2, null]);
    expect(findByName(one.children, 'board').attributes.seatEcho).toBe('seat:1');
    expect(findByName(two.children, 'board').attributes.seatEcho).toBe('seat:2');
    expect(findByName(spectator.children, 'board').attributes.seatEcho).toBe('seat:spectator');
  });

  it('refuses to claim two seats share a projection when a class derives attributes', () => {
    game.create(SharedBoard, 'board');
    expect(game.projectionSignaturesFor([1, 2])).toBeNull();
  });

  it('derives nothing for an element the seat cannot see', () => {
    character.hideFromAll();
    const node = game.toJSONForPlayer(2).children?.find((child) => child.id === character.id);
    expect(node?.attributes.__hidden).toBe(true);
    expect(node?.attributes.coordinates).toBeUndefined();
  });

  it('survives a whitelist that does not name the derived attribute', () => {
    const element = game.create(Whitelisted, 'w');
    element.player = game.getPlayer(1)!;

    const nonOwner = findByName(game.toJSONForPlayer(2).children, 'w');
    expect(nonOwner.attributes.shown).toBe('public');
    expect(nonOwner.attributes.hidden).toBeUndefined();
    expect(nonOwner.attributes.derived).toBe('computed');
  });

  it('names the class, attribute and seat when a derivation throws', () => {
    game.create(Throwing, 'thrower');
    expect(() => game.toJSONForPlayer(1)).toThrow(
      /Throwing\.seatAttributes\.boom.*seat 1.*derivation blew up/s,
    );
  });

  it('names the class and attribute when a derivation returns something unserializable', () => {
    game.create(Unserializable, 'bad');
    expect(() => game.toJSONForPlayer(1)).toThrow(
      /Unserializable\.seatAttributes\.callback.*callback\.nested.*function/s,
    );
  });

  it('refuses a derived name that the element also stores', () => {
    game.create(Colliding, 'collide');
    expect(() => game.toJSONForPlayer(1)).toThrow(
      /Colliding\.seatAttributes\.stored.*also stored/s,
    );
  });

  it('refuses a derived name the engine owns', () => {
    game.create(Reserved, 'reserved');
    expect(() => game.toJSONForPlayer(1)).toThrow(/Reserved\.seatAttributes\.name/);
  });

  it('lets a piece derive a name that only a player owns', () => {
    game.create(Tinted, 'tinted');
    expect(findByName(game.toJSONForPlayer(1).children, 'tinted').attributes.color).toBe('blue');
  });

  it('does not restore a derived value as stored state', () => {
    const restored = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
    restored.loadSerializedState(game.toJSONForPlayer(1));
    const restoredCharacter = restored.first(Character, 'hero')!;
    expect(Object.prototype.hasOwnProperty.call(restoredCharacter, 'coordinates')).toBe(false);
    expect(findByName(restored.toJSONForPlayer(1).children, 'hero').attributes.coordinates).toBe('AB-2');
  });
});
