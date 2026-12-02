import { describe, it, expect } from 'vitest';
import { ElementCollection } from './element-collection.js';
import { Game, GameElement, Piece, Player, Space } from '../index.js';
import type { GameOptions } from '../index.js';

class ShuffleGame extends Game<ShuffleGame, Player> {}

function fivePieces(): ElementCollection<Piece<ShuffleGame>> {
  const game = new ShuffleGame({ playerCount: 2, seed: 'shuffle' });
  const bag = game.create(Space<ShuffleGame>, 'bag');
  for (let i = 1; i <= 5; i++) bag.create(Piece<ShuffleGame>, `${i}`);
  return bag.all(Piece<ShuffleGame>);
}

describe('ElementCollection.shuffle', () => {
  it('shuffles deterministically using a stub rng', () => {
    const collection = fivePieces();

    let calls = 0;
    const stubRng = () => {
      calls++;
      return 0;
    };

    collection.shuffle(stubRng);

    // Fisher-Yates with random()=0 swaps each element with element 0, giving this order.
    expect(collection.map((piece) => piece.name)).toEqual(['2', '3', '4', '5', '1']);
    expect(calls).toBe(4);
  });

  it('rejects being invoked without an rng at runtime (no Math.random default)', () => {
    const collection = fivePieces();
    // The type forbids omitting random; an untyped caller must still get no Math.random fallback.
    const untypedShuffle = collection.shuffle as (random?: () => number) => ElementCollection<Piece<ShuffleGame>>;
    expect(() => untypedShuffle.call(collection)).toThrow();
  });
});

describe('ElementCollection finders with a class and a predicate', () => {
  class Crate extends Piece<FinderGame> {}
  class Hero extends Piece<FinderGame> {
    seat = 0;
  }
  class Yard extends Space<FinderGame> {}
  class FinderGame extends Game<FinderGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.registerElements([Yard, Crate, Hero]);
    }
  }

  function yard() {
    const game = new FinderGame({ playerCount: 2, seed: 'finder' });
    const here = game.create(Yard, 'here');
    for (let i = 0; i < 50; i++) here.create(Crate, `crate-${i}`);
    here.create(Hero, 'one').seat = 1;
    here.create(Hero, 'two').seat = 2;
    return game;
  }

  it('asks the predicate about elements of the named class only', () => {
    const game = yard();
    const asked: GameElement[] = [];
    const found = game.first(Hero, (hero) => {
      asked.push(hero);
      return hero.seat === 2;
    });

    expect(found?.name).toBe('two');
    expect(asked.every((element) => element instanceof Hero)).toBe(true);
    expect(asked).toHaveLength(2);
  });

  it('still asks a class-less finder about every element', () => {
    const game = yard();
    let asked = 0;
    game.all((element) => {
      asked += 1;
      return element instanceof Hero;
    });
    expect(asked).toBe(game.all().length);
  });
});

// Spreading a large array into the constructor overflowed the call stack (#763).
describe('ElementCollection on very large collections', () => {
  function bigBag(count: number) {
    const game = new ShuffleGame({ playerCount: 2, seed: 'big' });
    const bag = game.create(Space<ShuffleGame>, 'bag');
    for (let i = 0; i < count; i++) bag.create(Piece<ShuffleGame>, `${i}`);
    return bag;
  }

  it('returns .children of a space with 50,000 children as an ElementCollection', () => {
    const children = bigBag(50_000).children;
    expect(children).toBeInstanceOf(ElementCollection);
    expect(children.length).toBe(50_000);
  });

  it('sortBy over 50,000 elements returns an ElementCollection', () => {
    const sorted = bigBag(50_000).all(Piece<ShuffleGame>).sortBy((p) => p.name ?? '', 'desc');
    expect(sorted).toBeInstanceOf(ElementCollection);
    expect(sorted.length).toBe(50_000);
  });
});
