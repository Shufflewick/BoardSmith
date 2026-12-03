import { describe, it, expect, vi } from 'vitest';
import {
  Game,
  Player,
  Space,
  Card,
  Action,
  loop,
  eachPlayer,
  actionStep,
  simultaneousActionStep,
  type GameOptions,
  type FlowContext,
  type ElementJSON,
} from '../engine/index.js';
import { createTestGame, TestGame } from './test-game.js';
import {
  assertActionAvailable,
  assertActionNotAvailable,
  assertHidden,
  assertVisible,
} from './assertions.js';

class AssertionsFixtureGame extends Game<AssertionsFixtureGame, Player> {
  total = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create<AssertionsFixtureGame>('pick')
        .chooseFrom('value', { choices: [1, 2, 3] })
        .execute((args, ctx) => {
          ctx.game.total += args.value as number;
          return { success: true };
        }),
    );

    this.registerAction(
      Action.create<AssertionsFixtureGame>('pass')
        .execute(() => ({ success: true })),
    );

    this.registerAction(
      Action.create<AssertionsFixtureGame>('constrained')
        .chooseFrom('value', { choices: () => [] as number[] })
        .execute(() => ({ success: true })),
    );

    // 'constrained' is left out of the flow step so it is never available and the trace path runs
    this.setFlow({
      root: loop({
        while: (ctx) =>
          ctx.game.total < 6,
        maxIterations: 100,
        do: eachPlayer({
          do: actionStep({ actions: ['pick', 'pass'] }),
        }),
      }),
    });
  }
}

function makeFixture(): TestGame<AssertionsFixtureGame> {
  return createTestGame(AssertionsFixtureGame, {
    playerCount: 2,
    seed: 'assertions-test',
  });
}

describe('assertActionAvailable — TEST-03: trace-on-failure', () => {
  it('failure message includes debugInfo.reason for an unavailable action', () => {
    const testGame = makeFixture();

    let thrownError: Error | undefined;
    try {
      assertActionAvailable(testGame, 1, 'constrained');
    } catch (e) {
      thrownError = e as Error;
    }

    expect(thrownError).toBeDefined();
    expect(thrownError!.message).toContain('Why:');
    expect(thrownError!.message).toMatch(/value|no valid choice|No elements/i);
  });

  it('failure message includes per-selection note lines', () => {
    const testGame = makeFixture();

    let thrownError: Error | undefined;
    try {
      assertActionAvailable(testGame, 1, 'constrained');
    } catch (e) {
      thrownError = e as Error;
    }

    expect(thrownError).toBeDefined();
    expect(thrownError!.message).toContain('Selections:');
    expect(thrownError!.message).toMatch(/[✓✗]/);
  });

  it('failure message embeds the readable flow position (FLOW-01, Phase 123 Plan 03)', () => {
    const testGame = makeFixture();

    let thrownError: Error | undefined;
    try {
      assertActionAvailable(testGame, 1, 'constrained');
    } catch (e) {
      thrownError = e as Error;
    }

    expect(thrownError).toBeDefined();
    expect(thrownError!.message).toContain('Flow position:');
    expect(thrownError!.message).toMatch(/Flow position: .+/);
  });

  it('passing assertActionAvailable does NOT invoke debugActionAvailability', () => {
    const testGame = makeFixture();
    const spy = vi.spyOn(testGame.game, 'debugActionAvailability');

    expect(() => assertActionAvailable(testGame, 1, 'pick')).not.toThrow();
    expect(spy).not.toHaveBeenCalled();

    spy.mockRestore();
  });
});

describe('Selections block (#519)', () => {
  const selectionsBlock = (run: () => void): string => {
    try {
      run();
    } catch (e) {
      const match = /\nSelections:\n([\s\S]*?)\nFlow position/.exec((e as Error).message);
      expect(match, (e as Error).message).not.toBeNull();
      return match![1];
    }
    throw new Error('expected the call to throw');
  };

  it('doAction and assertActionAvailable list the same selections for the same unavailable action', () => {
    const fromDoAction = selectionsBlock(() => makeFixture().doAction(1, 'constrained', { value: 1 }));
    const fromAssertion = selectionsBlock(() => assertActionAvailable(makeFixture(), 1, 'constrained'));
    expect(fromDoAction).toContain("'value': 0 choices");
    expect(fromDoAction).toBe(fromAssertion);
  });
});

class BidPlayer extends Player<BidGame, BidPlayer> {
  hasBid = false;
}

class BidGame extends Game<BidGame, BidPlayer> {
  static PlayerClass = BidPlayer;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create<BidGame>('bid').execute((_args, ctx) => {
        (ctx.player as BidPlayer).hasBid = true;
        return { success: true };
      }),
    );

    this.registerAction(
      Action.create<BidGame>('fold').execute((_args, ctx) => {
        (ctx.player as BidPlayer).hasBid = true;
        return { success: true };
      }),
    );

    this.setFlow({
      root: simultaneousActionStep({
        actions: ['bid', 'fold'],
        playerDone: (_ctx, p) => (p as BidPlayer).hasBid,
      }),
    });
  }
}

function makeBidGame(): TestGame<BidGame> {
  return createTestGame(BidGame, { playerCount: 2, seed: 'bid-test' });
}

describe('assertActionAvailable — CR-01: simultaneous turns', () => {
  it('does NOT throw for an active simultaneous player with the action available', () => {
    const testGame = makeBidGame();
    expect(() => assertActionAvailable(testGame, 1, 'bid')).not.toThrow();
    expect(() => assertActionAvailable(testGame, 2, 'bid')).not.toThrow();
  });

  it('throws when the seat is active but the named action is not available', () => {
    const testGame = makeBidGame();
    expect(() => assertActionAvailable(testGame, 1, 'ask')).toThrow(/not available/i);
  });

  it('error message mentions awaitingPlayers when currentPlayer is undefined', () => {
    const testGame = makeBidGame();
    let err: Error | undefined;
    try {
      assertActionAvailable(testGame, 3, 'bid');
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeDefined();
    expect(err!.message).toMatch(/awaitingPlayers/i);
  });
});

describe('assertActionNotAvailable — CR-02: simultaneous turns', () => {
  it('does NOT silently pass when a simultaneous player IS active and action IS available', () => {
    const testGame = makeBidGame();
    expect(() => assertActionNotAvailable(testGame, 1, 'bid')).toThrow(
      /should NOT be available/i,
    );
  });

  it('passes (no throw) for a seat that is truly not active', () => {
    const testGame = makeBidGame();
    expect(() => assertActionNotAvailable(testGame, 3, 'bid')).not.toThrow();
  });

  it('passes after a player has completed their simultaneous action', () => {
    const testGame = makeBidGame();
    testGame.doAction(1, 'bid', {});
    expect(() => assertActionNotAvailable(testGame, 1, 'bid')).not.toThrow();
  });
});

class VisAssertCard extends Card<VisAssertGame> {
  rank!: string;
}

class VisAssertGame extends Game<VisAssertGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([VisAssertCard]);

    for (const player of this.all(Player)) {
      const hand = this.create(Space, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      hand.create(VisAssertCard, `card-${player.seat}`, { rank: String(player.seat) });
    }

    this.registerAction(
      Action.create<VisAssertGame>('pass').execute(() => ({ success: true })),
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

function makeVisAssertGame(): TestGame<VisAssertGame> {
  return createTestGame(VisAssertGame, { playerCount: 2, seed: 'vis-assert-seed' });
}

describe('assertHidden / assertVisible', () => {
  it('assertHidden passes (no throw) for a card genuinely hidden from the seat', () => {
    const tg = makeVisAssertGame();
    const opponentCard = tg.game.first(VisAssertCard, { name: 'card-2' })!;
    expect(() => assertHidden(opponentCard, 1)).not.toThrow();
  });

  it('assertHidden throws with the seat and surviving attribute keys when the element is actually visible', () => {
    const tg = makeVisAssertGame();
    const ownCard = tg.game.first(VisAssertCard, { name: 'card-1' })!;
    expect(() => assertHidden(ownCard, 1)).toThrow(/seat 1/);
    expect(() => assertHidden(ownCard, 1)).toThrow(/rank/);
  });

  it('assertVisible passes (no throw) for a card genuinely visible to the seat', () => {
    const tg = makeVisAssertGame();
    const ownCard = tg.game.first(VisAssertCard, { name: 'card-1' })!;
    expect(() => assertVisible(ownCard, 1)).not.toThrow();
  });

  it('assertVisible throws naming the element and seat when the element is actually hidden', () => {
    const tg = makeVisAssertGame();
    const opponentCard = tg.game.first(VisAssertCard, { name: 'card-2' })!;
    expect(() => assertVisible(opponentCard, 1)).toThrow(/VisAssertCard/);
    expect(() => assertVisible(opponentCard, 1)).toThrow(/seat 1/);
  });
});

class VisAssertStrippedCard extends Card<VisAssertPlayerViewGame> {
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

class VisAssertPlayerViewGame extends Game<VisAssertPlayerViewGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([VisAssertStrippedCard]);

    const display = this.create(Space, 'display');
    display.contentsVisible();
    display.create(VisAssertStrippedCard, 'stripped-card', { rank: 'X' });

    this.registerAction(
      Action.create<VisAssertPlayerViewGame>('pass').execute(() => ({ success: true })),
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
    game: VisAssertPlayerViewGame,
  ): ElementJSON => {
    const strippedCard = game.first(VisAssertStrippedCard, { name: 'stripped-card' });
    if (!strippedCard) return state;
    return stripNodeById(state, strippedCard.id);
  };
}

describe('assertHidden — honors static playerView post-transform', () => {
  it('assertHidden passes for a card that is isVisibleTo()=true but stripped by playerView', () => {
    const tg = createTestGame(VisAssertPlayerViewGame, { playerCount: 2, seed: 'vis-assert-pv-seed' });
    const card = tg.game.first(VisAssertStrippedCard, { name: 'stripped-card' })!;

    // isVisibleTo says visible, but assertHidden judges the final tree after playerView
    expect(card.isVisibleTo(1)).toBe(true);
    expect(() => assertHidden(card, 1)).not.toThrow();
  });
});

class VisAssertNestedCard extends Card<VisAssertNestedGame> {
  rank!: string;
}

class VisAssertNestedGame extends Game<VisAssertNestedGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([VisAssertNestedCard]);

    const vault = this.create(Space, 'vault');
    vault.contentsHidden();
    const shown = vault.create(VisAssertNestedCard, 'shown-in-vault', { rank: 'A' });
    shown.showToAll();

    const table = this.create(Space, 'table');
    const covered = table.create(VisAssertNestedCard, 'covered', { rank: 'B' });
    covered.hideFromAll();
    covered.create(VisAssertNestedCard, 'under-covered', { rank: 'C' });

    this.registerAction(
      Action.create<VisAssertNestedGame>('pass').execute(() => ({ success: true })),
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

describe('assertHidden / assertVisible — judged from the serialized tree without playerView (#909)', () => {
  function cardIn(name: string) {
    const tg = createTestGame(VisAssertNestedGame, { playerCount: 2, seed: 'vis-assert-909' });
    const card = tg.game.first(VisAssertNestedCard, { name })!;
    const sent = JSON.stringify(tg.game.toJSONForPlayer(1)).includes(`"id":${card.id},`);
    return { card, sent };
  }

  it('a child of a hideFromAll() card: seat 1 is never sent it, so it is hidden', () => {
    const { card, sent } = cardIn('under-covered');
    expect(card.isVisibleTo(1)).toBe(false);
    expect(sent).toBe(false);
    expect(() => assertHidden(card, 1)).not.toThrow();
    expect(() => assertVisible(card, 1)).toThrow(/NOT visible to seat 1/);
  });

  it('a showToAll() card in a contentsHidden() zone is sent to seat 1 (#758), so it is visible', () => {
    const { card, sent } = cardIn('shown-in-vault');
    expect(sent).toBe(true);
    expect(() => assertVisible(card, 1)).not.toThrow();
    expect(() => assertHidden(card, 1)).toThrow(/visible to seat 1/);
  });
});
