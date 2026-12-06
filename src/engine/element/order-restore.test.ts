import { describe, it, expect } from 'vitest';
import { Game, Player, Space, Card, type GameOptions } from '../index.js';

class OrderGame extends Game<OrderGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Space, Card]);
  }
}

const options = { playerCount: 2, elementIdKey: '0123456789abcdef' };

function stackingSpaceIn(game: OrderGame, concealment: 'hidden' | 'count-only' | 'in count-only zone'): void {
  if (concealment !== 'in count-only zone') {
    const stack = game.create(Space, 'stack');
    stack.setOrder('stacking');
    stack.setVisibility(concealment);
    return;
  }
  const zone = game.create(Space, 'zone');
  zone.contentsCountOnly();
  zone.create(Space, 'stack').setOrder('stacking');
}

describe('a container order mode survives every restore (#1966)', () => {
  for (const concealment of ['hidden', 'count-only', 'in count-only zone'] as const) {
    it(`a seat view keeps the order of a stacking Space ${concealment}`, () => {
      const truth = new OrderGame(options);
      stackingSpaceIn(truth, concealment);

      const seat = new OrderGame(options);
      seat.loadSerializedState(truth.toJSONForPlayer(1), { adoptIds: true });
      const stack = seat.all(Space).at(-1)!;
      stack.create(Card, 'A');
      stack.create(Card, 'B');

      expect(stack.all(Card).map((card) => card.name)).toEqual(['B', 'A']);
    });
  }

  it("keeps the pile's order mode", () => {
    const game = new OrderGame(options);
    game.pile.setOrder('stacking');
    const restored = new OrderGame(options);
    restored.loadSerializedState(game.toJSON());

    restored.create(Card, 'A').remove();
    restored.create(Card, 'B').remove();

    expect(restored.pile.all(Card).map((card) => card.name)).toEqual(['B', 'A']);
  });

  it("restores the root's order mode, whatever the live root holds", () => {
    const game = new OrderGame(options);
    const saved = game.toJSON();
    game.setOrder('stacking');
    game.loadSerializedState(saved);

    game.create(Card, 'A');
    game.create(Card, 'B');

    expect(game.all(Card).map((card) => card.name)).toEqual(['A', 'B']);
  });
});
