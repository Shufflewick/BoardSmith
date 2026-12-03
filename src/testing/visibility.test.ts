import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Space,
  Card,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
  type ElementJSON,
} from '../engine/index.js';
import { createTestGame, TestGame } from './test-game.js';
import { isElementVisible } from './visibility.js';

class FixtureCard extends Card<NoPlayerViewGame> {
  rank!: string;
}

class NoPlayerViewGame extends Game<NoPlayerViewGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([FixtureCard]);

    for (const player of this.all(Player)) {
      const hand = this.create(Space, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      hand.create(FixtureCard, `hand-card-${player.seat}`, { rank: 'H' });

      const vault = this.create(Space, `vault-${player.seat}`);
      vault.player = player;
      vault.contentsHidden();
      vault.create(FixtureCard, `vault-card-${player.seat}`, { rank: 'V' });

      const stash = this.create(Space, `stash-${player.seat}`);
      stash.player = player;
      stash.contentsCountOnly();
      stash.create(FixtureCard, `stash-card-${player.seat}`, { rank: 'S' });

      const display = this.create(Space, `display-${player.seat}`);
      display.player = player;
      display.contentsVisible();
      display.create(FixtureCard, `display-card-${player.seat}`, { rank: 'D' });
    }

    this.registerAction(
      Action.create<NoPlayerViewGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function makeNoPlayerViewGame(): TestGame<NoPlayerViewGame> {
  return createTestGame(NoPlayerViewGame, { playerCount: 2, seed: 'vis-01-no-playerview' });
}

describe('isElementVisible — no static playerView', () => {
  it('owner sees their own hand card (owner-only zone)', () => {
    const tg = makeNoPlayerViewGame();
    const card = tg.game.first(FixtureCard, { name: 'hand-card-1' })!;
    expect(isElementVisible(card, 1)).toBe(true);
  });

  it('non-owner does NOT see the other player\'s hand card (owner-only zone)', () => {
    const tg = makeNoPlayerViewGame();
    const card = tg.game.first(FixtureCard, { name: 'hand-card-1' })!;
    expect(isElementVisible(card, 2)).toBe(false);
  });

  it('nobody sees a vault card (hidden zone), including the owner', () => {
    const tg = makeNoPlayerViewGame();
    const card = tg.game.first(FixtureCard, { name: 'vault-card-1' })!;
    expect(isElementVisible(card, 1)).toBe(false);
    expect(isElementVisible(card, 2)).toBe(false);
  });

  it('a count-only card is not visible to a non-owner (identity hidden)', () => {
    const tg = makeNoPlayerViewGame();
    const card = tg.game.first(FixtureCard, { name: 'stash-card-1' })!;
    expect(isElementVisible(card, 2)).toBe(false);
  });

  it('an all-visible display card is visible to everyone, including spectators (seat 0)', () => {
    const tg = makeNoPlayerViewGame();
    const card = tg.game.first(FixtureCard, { name: 'display-card-1' })!;
    expect(isElementVisible(card, 1)).toBe(true);
    expect(isElementVisible(card, 2)).toBe(true);
    expect(isElementVisible(card, 0)).toBe(true);
  });

  it('a hidden vault card is not visible to a spectator (seat 0)', () => {
    const tg = makeNoPlayerViewGame();
    const card = tg.game.first(FixtureCard, { name: 'vault-card-1' })!;
    expect(isElementVisible(card, 0)).toBe(false);
  });
});

class StrippedCard extends Card<WithPlayerViewGame> {
  rank!: string;
}

function stripNodeById(node: ElementJSON, id: number): ElementJSON {
  if (!node.children) return node;
  return {
    ...node,
    children: node.children
      .filter((child) => child.id !== id)
      .map((child) => stripNodeById(child, id)),
  };
}

class WithPlayerViewGame extends Game<WithPlayerViewGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([StrippedCard]);

    const display = this.create(Space, 'display');
    display.contentsVisible();
    display.create(StrippedCard, 'stripped-card', { rank: 'X' });
    display.create(StrippedCard, 'kept-card', { rank: 'Y' });

    this.registerAction(
      Action.create<WithPlayerViewGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }

  static override playerView = (
    state: ElementJSON,
    _playerSeat: number | null,
    game: WithPlayerViewGame,
  ): ElementJSON => {
    const strippedCard = game.first(StrippedCard, { name: 'stripped-card' });
    if (!strippedCard) return state;
    return stripNodeById(state, strippedCard.id);
  };
}

function makeWithPlayerViewGame(): TestGame<WithPlayerViewGame> {
  return createTestGame(WithPlayerViewGame, { playerCount: 2, seed: 'vis-01-playerview' });
}

describe('isElementVisible — static playerView post-transform honored', () => {
  it('isVisibleTo(seat) is true for the stripped card (pre-transform rule sees it as visible)', () => {
    const tg = makeWithPlayerViewGame();
    const card = tg.game.first(StrippedCard, { name: 'stripped-card' })!;
    expect(card.isVisibleTo(1)).toBe(true);
  });

  it('isElementVisible returns FALSE for the stripped card — the playerView hook removed it from the final tree', () => {
    const tg = makeWithPlayerViewGame();
    const card = tg.game.first(StrippedCard, { name: 'stripped-card' })!;
    expect(isElementVisible(card, 1)).toBe(false);
  });

  it('isElementVisible returns TRUE for the non-stripped card in the same all-visible zone', () => {
    const tg = makeWithPlayerViewGame();
    const kept = tg.game.first(StrippedCard, { name: 'kept-card' })!;
    expect(isElementVisible(kept, 1)).toBe(true);
  });
});
