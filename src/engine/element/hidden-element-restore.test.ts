import { describe, it, expect, beforeEach } from 'vitest';
import { Game, Player, Card, Space, type GameOptions, type ElementJSON } from '../index.js';
import { RedactedAttributeError } from '../errors.js';

// A restore must be built with the id key its state was minted under (#447).
const ID_KEY = '0000000000000001';

class PlayingCard extends Card<TestGame> {
  static override visibleAttributes = ['rank'];
  rank!: string;
  suit!: string;
  wager = 0;
}

class Hand extends Space<TestGame> {}
class Table extends Space<TestGame> {}

class TestGame extends Game<TestGame, Player> {
  hands: Hand[] = [];
  table!: Table;
  faceDown!: PlayingCard;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([PlayingCard, Hand, Table]);

    for (const player of this.players) {
      const hand = this.create(Hand, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      const card = hand.create(PlayingCard, `card-${player.seat}`, {
        rank: `R${player.seat}`,
        suit: 'H',
        wager: player.seat * 3,
      });
      card.faceUp = false;
      this.hands.push(hand);
    }

    this.table = this.create(Table, 'table');
    this.faceDown = this.table.create(PlayingCard, 'faceDown', {
      rank: 'K',
      suit: 'S',
      wager: 7,
    });
    this.faceDown.showOnlyTo(2);
  }
}

function restoreForSeat(game: TestGame, seat: number | null): TestGame {
  const restored = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
  restored.loadSerializedState(game.toJSONForPlayer(seat));
  return restored;
}

function handCard(game: TestGame, seat: number): PlayingCard {
  const hand = game.first(Hand, `hand-${seat}`)!;
  return hand.first(PlayingCard)!;
}

function findById(json: ElementJSON, id: number): ElementJSON | undefined {
  if (json.id === id) return json;
  for (const child of json.children ?? []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return undefined;
}

describe('#147: a hidden element restores as unknown, not as its class defaults', () => {
  let game: TestGame;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
  });

  it('withholds every attribute of an opponent-owned zone child', () => {
    const opponentCard = handCard(restoreForSeat(game, 1), 2);

    expect(opponentCard.isAttributeRedacted('rank')).toBe(true);
    expect(opponentCard.isAttributeRedacted('suit')).toBe(true);
    expect(opponentCard.isAttributeRedacted('wager')).toBe(true);
    expect(() => opponentCard.rank).toThrow(RedactedAttributeError);
    expect(() => opponentCard.suit).toThrow(RedactedAttributeError);
    expect(() => opponentCard.wager).toThrow(RedactedAttributeError);
  });

  it('withholds every attribute of an individually hidden element', () => {
    const restored = restoreForSeat(game, 1);
    const hidden = restored.first(Table, 'table')!.first(PlayingCard)!;

    expect([...hidden.redactedAttributes].sort()).toEqual(['faceUp', 'name', 'rank', 'suit', 'wager']);
    expect(() => hidden.rank).toThrow(RedactedAttributeError);
  });

  it('says the element was hidden, not that a whitelist withheld the attribute', () => {
    let message = '';
    try {
      void handCard(restoreForSeat(game, 1), 2).rank;
    } catch (e) {
      message = (e as Error).message;
    }

    expect(message).toContain('rank');
    expect(message).toContain('PlayingCard');
    expect(message).toContain('hidden');
    expect(message).toContain('isAttributeRedacted');
  });

  it('keeps what the placeholder genuinely carries known and unredacted', () => {
    const opponentCard = handCard(restoreForSeat(game, 1), 2);

    expect((opponentCard as unknown as Record<string, unknown>).__hidden).toBe(true);
    expect(opponentCard.isAttributeRedacted('__hidden')).toBe(false);
    expect(opponentCard.parent?.name).toBe('hand-2');
    expect(opponentCard.isAttributeRedacted('$type')).toBe(false);
  });

  it('does not touch the owner\'s own cards, nor a fully visible view', () => {
    const own = handCard(restoreForSeat(game, 1), 1);
    expect(own.rank).toBe('R1');
    expect(own.wager).toBe(3);
    expect(own.redactedAttributes).toEqual([]);

    expect(handCard(game, 2).rank).toBe('R2');
    expect(handCard(game, 2).isAttributeRedacted('rank')).toBe(false);
  });

  it('withholds from a spectator too', () => {
    const spectatorCard = handCard(restoreForSeat(game, null), 1);
    expect(() => spectatorCard.rank).toThrow(RedactedAttributeError);
  });

  it('survives re-serialization of the already-redacted clone', () => {
    const once = restoreForSeat(game, 1);
    const twice = new TestGame({ playerCount: 2, elementIdKey: ID_KEY });
    twice.loadSerializedState(once.toJSON());

    const card = handCard(twice, 2);
    expect(card.isAttributeRedacted('rank')).toBe(true);
    expect(() => card.rank).toThrow(RedactedAttributeError);
  });

  it('never puts a withheld value on the wire when the clone re-serializes', () => {
    const once = restoreForSeat(game, 1);
    const card = handCard(once, 2);
    const json = findById(once.toJSON(), card.id)!;

    expect(json.attributes.rank).toBeUndefined();
    expect(json.attributes.wager).toBeUndefined();
    expect(json.attributes.__hidden).toBe(true);
  });

  it('lets a determinization sampler supply a value, which then reads back', () => {
    const restored = restoreForSeat(game, 1);
    const card = handCard(restored, 2);

    card.rank = 'Q';
    expect(card.rank).toBe('Q');
    expect(card.isAttributeRedacted('rank')).toBe(false);
    expect(card.redactedAttributes).not.toContain('rank');
    expect(findById(restored.toJSON(), card.id)!.attributes.rank).toBe('Q');
  });
});

class TintedCard extends Card<TintedGame> {
  static override visibleAttributes: string[] = [];
  color = 'red';
  colorLabel = 'Red';
  seat = 7;
  status = 'fresh';
}

class TintedGame extends Game<TintedGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([TintedCard, Hand, Table]);
    const hand = this.create(Hand, 'hand-2');
    hand.player = this.getPlayer(2)!;
    hand.contentsVisibleToOwner();
    hand.create(TintedCard, 'hidden');
    this.create(Table, 'table').create(TintedCard, 'shown');
  }
}

describe('#1433: a non-player element\'s color, seat and status are its own game attributes', () => {
  const truth = new TintedGame({ playerCount: 2, elementIdKey: ID_KEY });
  const restored = new TintedGame({ playerCount: 2, elementIdKey: ID_KEY });
  restored.loadSerializedState(truth.toJSONForPlayer(1));

  it.each([
    ['hidden', () => restored.first(Hand, 'hand-2')!.first(TintedCard)!],
    ['shown', () => restored.first(Table, 'table')!.first(TintedCard)!],
  ])('withholds them on the %s card', (_where, card) => {

    expect(card().redactedAttributes).toEqual(expect.arrayContaining(['color', 'colorLabel', 'seat', 'status']));
    expect(() => card().color).toThrow(RedactedAttributeError);
  });

  it('still tells every seat a player\'s colour', () => {
    const rival = restored.getPlayer(2)!;

    expect(rival.isAttributeRedacted('color')).toBe(false);
    expect(rival.color).toBe(truth.getPlayer(2)!.color);
  });
});
