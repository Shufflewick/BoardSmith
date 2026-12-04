import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Hand,
  Card,
  Space,
  Piece,
  Action,
  eachPlayer,
  actionStep,
  type GameOptions,
  type ElementJSON,
} from '../engine/index.js';
import { createTestGame, TestGame } from './test-game.js';

class FixtureCard extends Card<FixtureGame> {
  rank!: string;
}

class FixtureGame extends Game<FixtureGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    this.registerElements([FixtureCard]);

    for (const player of this.all(Player)) {
      const hand = this.create(Hand, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      hand.create(FixtureCard, `card-p${player.seat}`, { rank: String(player.seat) });
    }

    this.registerAction(
      Action.create<FixtureGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
    });
  }
}

function findChildByName(
  json: ElementJSON,
  name: string,
): ElementJSON | undefined {
  return json.children?.find((c) => c.name === name);
}

describe('TestGame.getPlayerView — TEST-01: typed observable state', () => {
  let testGame: TestGame<FixtureGame>;

  function makeGame() {
    return createTestGame(FixtureGame, { playerCount: 2, seed: 'test-01-seed' });
  }

  describe('getPlayerView(seat) returns a PlayerStateView', () => {
    it('returns an object with the player field matching the requested seat', () => {
      testGame = makeGame();
      const view = testGame.getPlayerView(1);
      expect(view.player).toBe(1);
    });

    it('returns view.player === 2 when seat 2 is requested', () => {
      testGame = makeGame();
      const view = testGame.getPlayerView(2);
      expect(view.player).toBe(2);
    });

    it('returns a view with a flowState field reflecting the active turn', () => {
      testGame = makeGame();
      const view = testGame.getPlayerView(1);
      expect(view.flowState).toBeDefined();
      expect(typeof view.flowState!.awaitingInput).toBe('boolean');
      expect(typeof view.flowState!.isMyTurn).toBe('boolean');
    });

    it('view.flowState.isMyTurn is true for the active seat and false for others', () => {
      testGame = makeGame();
      const activeFlowState = testGame.getFlowState();
      const activePlayer = activeFlowState?.currentPlayer;
      expect(activePlayer).toBeDefined();

      const activeView = testGame.getPlayerView(activePlayer!);
      expect(activeView.flowState?.isMyTurn).toBe(true);

      const otherSeat = activePlayer === 1 ? 2 : 1;
      const otherView = testGame.getPlayerView(otherSeat);
      expect(otherView.flowState?.isMyTurn).toBe(false);
    });
  });

  describe('hidden-info exclusion — perspective filter is in effect', () => {
    it('player 1 cannot see the contents of player 2 hand (cards are hidden)', () => {
      testGame = makeGame();
      const p1View = testGame.getPlayerView(1);

      const hand2 = findChildByName(p1View.state, 'hand-2');
      expect(hand2).toBeDefined();
      expect(hand2!.children).toBeDefined();
      expect(hand2!.children!.length).toBeGreaterThan(0);

      for (const child of hand2!.children!) {
        expect(
          child.attributes.__hidden,
          `card in hand-2 should be hidden from player 1's view`,
        ).toBe(true);
        expect(
          child.attributes.rank,
          `card rank must not be visible to non-owner`,
        ).toBeUndefined();
      }
    });

    it('player 2 cannot see the contents of player 1 hand (cards are hidden)', () => {
      testGame = makeGame();
      const p2View = testGame.getPlayerView(2);

      const hand1 = findChildByName(p2View.state, 'hand-1');
      expect(hand1).toBeDefined();
      expect(hand1!.children).toBeDefined();
      expect(hand1!.children!.length).toBeGreaterThan(0);

      for (const child of hand1!.children!) {
        expect(
          child.attributes.__hidden,
          `card in hand-1 should be hidden from player 2's view`,
        ).toBe(true);
        expect(child.attributes.rank).toBeUndefined();
      }
    });

    it('each player CAN see the contents of their own hand', () => {
      testGame = makeGame();

      const p1View = testGame.getPlayerView(1);
      const ownHand1 = findChildByName(p1View.state, 'hand-1');
      expect(ownHand1).toBeDefined();
      const ownCards1 = ownHand1!.children ?? [];
      expect(ownCards1.length).toBeGreaterThan(0);
      for (const card of ownCards1) {
        expect(card.attributes.__hidden).toBeUndefined();
        expect(card.attributes.rank).toBe('1');
      }

      const p2View = testGame.getPlayerView(2);
      const ownHand2 = findChildByName(p2View.state, 'hand-2');
      expect(ownHand2).toBeDefined();
      const ownCards2 = ownHand2!.children ?? [];
      expect(ownCards2.length).toBeGreaterThan(0);
      for (const card of ownCards2) {
        expect(card.attributes.__hidden).toBeUndefined();
        expect(card.attributes.rank).toBe('2');
      }
    });

    it('views for seat 1 and seat 2 are distinct (per-seat perspective)', () => {
      testGame = makeGame();
      const p1View = testGame.getPlayerView(1);
      const p2View = testGame.getPlayerView(2);

      expect(p1View.player).not.toBe(p2View.player);
      expect(p1View.flowState?.isMyTurn).not.toBe(p2View.flowState?.isMyTurn);
    });
  });

  describe('testGame.game', () => {
    it('testGame.game is the same instance used by the runner', () => {
      testGame = makeGame();
      expect(testGame.game).toBe(testGame.runner.game);
    });
  });
});

class TST01Game extends Game<TST01Game, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<TST01Game>('pass').execute(() => ({ success: true })),
    );
    this.setFlow({ root: actionStep({ actions: ['pass'] }) });
  }
}

describe('doAction throw-on-failure (TST-01)', () => {
  it('doAction THROWS when the action is unavailable, naming the action and seat, with an availability trace', () => {
    const testGame = createTestGame(TST01Game, { playerCount: 2, seed: 'tst-01-throw' });

    expect(() => testGame.doAction(1, 'notAnAction', {})).toThrow(/notAnAction/);
    try {
      testGame.doAction(1, 'notAnAction', {});
      throw new Error('expected doAction to throw');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('notAnAction');
      expect(message).toMatch(/seat 1|player 1/i);
      expect(message).toMatch(/Why:|Flow position:/);
    }
  });

  it('tryAction returns { success: false } WITHOUT throwing for the same unavailable action', () => {
    const testGame = createTestGame(TST01Game, { playerCount: 2, seed: 'tst-01-try' });

    let result: { success: boolean } | undefined;
    expect(() => {
      result = testGame.tryAction(1, 'notAnAction', {});
    }).not.toThrow();
    expect(result?.success).toBe(false);
  });

  it('doAction does NOT throw for a valid action and completes normally', () => {
    const testGame = createTestGame(TST01Game, { playerCount: 2, seed: 'tst-01-valid' });

    expect(() => testGame.doAction(1, 'pass', {})).not.toThrow();
    expect(testGame.isComplete()).toBe(true);
  });
});

class DisabledChoiceGame extends Game<DisabledChoiceGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create<DisabledChoiceGame>('pickFruit')
        .chooseFrom('fruit', {
          prompt: 'Choose a fruit',
          choices: ['apple', 'banana', 'cherry'],
          disabled: (choice) => (choice === 'banana' ? 'Out of stock' : false),
        })
        .execute(() => ({ success: true })),
    );

    this.setFlow({ root: actionStep({ actions: ['pickFruit'] }) });
  }
}

describe('TestGame.getActionSpaceWithChoices — FLOW-02 (Phase 123 Plan 03)', () => {
  it('surfaces disabled choices with their reason alongside enabled choices', () => {
    const testGame = createTestGame(DisabledChoiceGame, { playerCount: 1, seed: 'flow-02-disabled' });

    const view = testGame.getActionSpaceWithChoices(1);
    const pickFruit = view.actions.find((a) => a.name === 'pickFruit');
    expect(pickFruit).toBeDefined();

    const fruitSelection = pickFruit!.selections.find((s) => s.name === 'fruit');
    expect(fruitSelection).toBeDefined();
    expect(fruitSelection!.choices).toHaveLength(3);

    const banana = fruitSelection!.choices.find((c) => c.value === 'banana');
    expect(banana).toBeDefined();
    expect(banana!.disabled).toBe('Out of stock');

    const apple = fruitSelection!.choices.find((c) => c.value === 'apple');
    expect(apple).toBeDefined();
    expect(apple!.disabled).toBe(false);
  });

  it('returns { actions: [] } for an out-of-range seat (no throw)', () => {
    const testGame = createTestGame(DisabledChoiceGame, { playerCount: 1, seed: 'flow-02-oob' });
    expect(() => testGame.getActionSpaceWithChoices(99)).not.toThrow();
    expect(testGame.getActionSpaceWithChoices(99)).toEqual({ actions: [] });
  });

});

class Paint extends Piece<HeldFollowUpGame> {
  color!: string;
}

class HeldFollowUpGame extends Game<HeldFollowUpGame, Player> {
  moved = false;
  pickOpen = false;
  followUpShade: string | null | undefined = undefined;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Paint]);
    const tray = this.create(Space, 'tray');
    const red = tray.create(Paint, 'red-paint', { color: 'red' });
    tray.create(Paint, 'blue-paint', { color: 'blue' });

    this.registerAction(
      Action.create<HeldFollowUpGame>('move')
        .condition({ 'has not moved': () => !this.moved })
        .execute(() => {
          this.moved = true;
          const args = this.followUpShade === undefined ? { paint: red.id } : { paint: red.id, shade: this.followUpShade };
          return { success: true, followUp: { action: 'pick', args } };
        }),
    );
    this.registerAction(
      Action.create<HeldFollowUpGame>('pick')
        .condition({ 'pick is open': () => this.pickOpen })
        .chooseElement('paint', { elementClass: Paint })
        .chooseFrom('shade', {
          prompt: (ctx) => `Choose a shade of ${(ctx.args.paint as Paint | undefined)?.color.toUpperCase() ?? 'paint'}`,
          choices: (ctx) => ((ctx.args.paint as Paint | undefined)?.color === 'red' ? ['crimson', 'scarlet'] : ['navy']),
        })
        .execute(() => ({ success: true })),
    );

    this.setFlow({ root: actionStep({ actions: ['move', 'pick'] }) });
  }
}

describe('action-space APIs offer the follow-up a seat holds (#1934)', () => {
  it('lists the held follow-up once, even when its own condition is false, with only its unanswered picks to submit', () => {
    const testGame = createTestGame(HeldFollowUpGame, { playerCount: 1, seed: 'held-follow-up' });
    testGame.doAction(1, 'move');

    const space = testGame.game.getActionSpace(1);
    expect(space.actions.map((a) => a.name)).toEqual(['pick']);
    expect(space.actions[0]!.argTemplate).toEqual({ shade: { __required: true } });
    expect(space.actions[0]!.selections.find((s) => s.name === 'shade')!.prompt).toBe('Choose a shade of RED');

    const withChoices = testGame.getActionSpaceWithChoices(1);
    expect(withChoices.actions.map((a) => a.name)).toEqual(['pick']);
    const shade = withChoices.actions[0]!.selections.find((s) => s.name === 'shade');
    expect(shade!.choices.map((c) => c.value)).toEqual(['crimson', 'scarlet']);

    testGame.doAction(1, 'pick', { shade: 'crimson' });
    expect(testGame.isComplete()).toBe(true);
  });

  it('asks for a pick the follow-up passes as null', () => {
    const testGame = createTestGame(HeldFollowUpGame, { playerCount: 1, seed: 'held-follow-up-null' });
    testGame.game.followUpShade = null;
    testGame.doAction(1, 'move');

    expect(testGame.game.getActionSpace(1).actions[0]!.argTemplate).toEqual({ shade: { __required: true } });
  });

  it('lists a held follow-up the step also offers only once', () => {
    const testGame = createTestGame(HeldFollowUpGame, { playerCount: 1, seed: 'held-follow-up-listed' });
    testGame.game.pickOpen = true;
    testGame.doAction(1, 'move');

    expect(testGame.game.getActionSpace(1).actions.map((a) => a.name)).toEqual(['pick']);
    expect(testGame.getActionSpaceWithChoices(1).actions.map((a) => a.name)).toEqual(['pick']);
  });
});

class SeedToken extends Piece<SeedFixtureGame> {
  label!: string;
}

class SeedFixtureGame extends Game<SeedFixtureGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    this.registerElements([SeedToken]);

    const deck = this.create(Space, 'deck');
    for (let i = 0; i < 10; i++) {
      deck.create(SeedToken, `token-${i}`, { label: `token-${i}` });
    }
    deck.shuffle();

    this.registerAction(
      Action.create<SeedFixtureGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({ root: actionStep({ actions: ['pass'] }) });
  }
}

describe('deterministic default seed (TST-02)', () => {
  it('two TestGames created with NO seed option produce identical shuffles', () => {
    const gameA = createTestGame(SeedFixtureGame, { playerCount: 1 });
    const orderA = gameA.game.first(Space, 'deck')!.all(SeedToken).map((t) => t.label);

    const gameB = createTestGame(SeedFixtureGame, { playerCount: 1 });
    const orderB = gameB.game.first(Space, 'deck')!.all(SeedToken).map((t) => t.label);

    expect(orderA).toEqual(orderB);
    expect(orderA).not.toEqual(
      Array.from({ length: 10 }, (_, i) => `token-${i}`),
    );
  });

  it('testGame.seed returns the resolved seed — fixed literal default when unset', () => {
    const testGame = createTestGame(SeedFixtureGame, { playerCount: 1 });
    expect(testGame.seed).toBeTypeOf('string');
    expect(testGame.seed).not.toMatch(/^test-\d+$/);
  });

  it('testGame.seed returns the caller-supplied seed when explicitly set', () => {
    const testGame = createTestGame(SeedFixtureGame, { playerCount: 1, seed: 'my-explicit-seed' });
    expect(testGame.seed).toBe('my-explicit-seed');
  });
});
