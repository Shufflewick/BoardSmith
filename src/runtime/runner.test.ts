import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  Game,
  Space,
  Piece,
  Player,
  Action,
  type FlowDefinition,
  loop,
  eachPlayer,
  actionStep,
  simultaneousActionStep,
  sequence,
  execute,
  switchOn,
  type FlowContext,
  checkpointCount,
} from '../engine/index.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';
import { GameRunner, describeCheckpointAbsence, type RunnerCheckpointPolicy } from './runner.js';
import { ErrorCode } from '../types/protocol.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import {
  collectFixtureDefinition,
  CollectGame,
  Equipment,
} from '../session/testing/fixtures/collect-fixture.js';
import type { Op } from '../session/stateless-ops.js';
import { succeeded } from '../session/op-result.test-helper.js';

class TestGame extends Game<TestGame, Player> {
  deck!: Deck;
  hands!: Hand[];

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);

    this.registerElements([Card, Hand, Deck]);

    this.deck = this.create(Deck, 'deck');
    this.deck.contentsHidden();

    this.hands = [];
    for (const player of this.all(Player)) {
      const hand = this.create(Hand, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      this.hands.push(hand);
    }

    for (let i = 0; i < 20; i++) {
      this.deck.create(Card, `card-${i}`, { suit: 'H', rank: String((i % 13) + 1) });
    }

    for (let i = 0; i < 3; i++) {
      for (const hand of this.hands) {
        const card = this.deck.first(Card);
        if (card) card.putInto(hand);
      }
    }

    const drawAction = Action.create('draw')
      .prompt('Draw a card')
      .condition({
        'deck has cards': () => this.deck.count(Card) > 0,
      })
      .execute((args, ctx) => {
        const card = this.deck.first(Card);
        if (card) {
          // player.seat is 1-indexed, hands array is 0-indexed
          const hand = this.hands[ctx.player.seat - 1];
          card.putInto(hand);
          ctx.game.message(`${ctx.player.name} drew a card`);
        }
        return { success: true };
      });

    const passAction = Action.create('pass')
      .prompt('Pass turn')
      .execute((args, ctx) => {
        ctx.game.message(`${ctx.player.name} passed`);
        return { success: true };
      });

    this.registerActions(drawAction, passAction);

    const gameFlow: FlowDefinition = {
      root: loop({
        while: (ctx: FlowContext) => (ctx.get<number>('round') ?? 1) <= 2,
        maxIterations: 10,
        do: eachPlayer({
          do: actionStep({
            actions: ['draw', 'pass'],
          }),
        }),
      }),
      setup: (ctx) => ctx.set('round', 1),
    };
    this.setFlow(gameFlow);
  }
}

class Card extends Piece<TestGame> {
  suit!: string;
  rank!: string;
}

class Hand extends Space<TestGame> {}
class Deck extends Space<TestGame> {}

// TestGame ends after 20 actions, too short to show per-action retention cost.
class LongGame extends Game<LongGame, Player> {
  board!: Deck;

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerElements([Card, Hand, Deck]);
    this.board = this.create(Deck, 'board');
    for (let i = 0; i < 40; i++) {
      this.board.create(Card, `token-${i}`, { suit: 'S', rank: String(i) });
    }
    this.registerActions(
      Action.create('pass').prompt('Pass').execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 400,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}


class MisdeclaredRefusalGame extends Game<MisdeclaredRefusalGame, Player> {
  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerActions(
      Action.create('refuse')
        .prompt('Refuse')
        .execute(() => ({ success: false, message: 'The wagon is worn through.' })),
      Action.create('refuseSilently')
        .prompt('Refuse with an empty error')
        .execute(() => ({ success: false, error: '   ' })),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['refuse', 'refuseSilently'] }) }),
      }),
    });
  }
}

class SimultaneousTestGame extends Game<SimultaneousTestGame, Player> {
  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);

    const testAction = Action.create('test')
      .chooseFrom('choice', { choices: ['a', 'b', 'c'] })
      .execute((args) => ({ success: true, data: { choice: args.choice } }));

    this.registerAction(testAction);

    const flow: FlowDefinition = {
      root: simultaneousActionStep({
        actions: ['test'],
      }),
    };
    this.setFlow(flow);
  }
}

// Throws from a flow execute node, not Action.execute (which ActionExecutor wraps), so nothing catches it early.
class ThrowingFlowGame extends Game<ThrowingFlowGame, Player> {
  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);

    const triggerAction = Action.create('trigger')
      .prompt('Trigger')
      .execute(() => ({ success: true }));

    this.registerActions(triggerAction);

    const flow: FlowDefinition = {
      root: sequence(
        actionStep({ actions: ['trigger'] }),
        execute(() => {
          throw new Error('Kaboom');
        })
      ),
    };
    this.setFlow(flow);
  }
}

class UnmatchedSwitchGame extends Game<UnmatchedSwitchGame, Player> {
  mode = 'initial';

  constructor(options: { playerCount: number; seed?: string }) {
    super(options);

    const setMode = Action.create('setMode')
      .prompt('Set mode')
      .execute((args, ctx) => {
        (ctx.game as UnmatchedSwitchGame).mode = 'unexpected';
        return { success: true };
      });
    this.registerActions(setMode);

    this.setFlow({
      root: sequence(
        actionStep({ actions: ['setMode'] }),
        switchOn({
          on: (ctx) => (ctx.game as UnmatchedSwitchGame).mode,
          cases: {
            expected: execute(() => {}),
          },
        })
      ),
    });
  }
}

describe('GameRunner', () => {
  describe('game flow', () => {
    let runner: GameRunner<TestGame>;

    beforeEach(() => {
      runner = new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
      });
    });

    it('should start the game flow', () => {
      const state = runner.start();

      expect(state.awaitingInput).toBe(true);
      expect(state.currentPlayer).toBe(1);
      expect(state.availableActions).toContain('draw');
      expect(state.availableActions).toContain('pass');
    });

    it('should perform an action and record it', () => {
      runner.start();

      const result = runner.performAction('draw', 1, {});

      expect(result.success).toBe(true);
      expect(result.serializedAction).toBeDefined();
      expect(result.serializedAction?.name).toBe('draw');
      expect(result.serializedAction?.player).toBe(1);
      expect(runner.actionHistory).toHaveLength(1);
    });

    it('should reject action from wrong player', () => {
      runner.start();

      const result = runner.performAction('draw', 2, {});

      expect(result.success).toBe(false);
      expect(result.error).toContain('turn');
      expect(result.errorCode).toBe(ErrorCode.NOT_YOUR_TURN);
    });

    it('should report INVALID_PLAYER for an unknown seat', () => {
      runner.start();

      const result = runner.performAction('draw', 99, {});

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.INVALID_PLAYER);
    });

    it('builds no player view when it performs an action', () => {
      runner.start();
      const seatViews = vi.spyOn(runner.game, 'toJSONForPlayer');
      try {
        const result = runner.performAction('draw', 1, {});

        expect(result.success).toBe(true);
        expect(result).not.toHaveProperty('playerViews');
        expect(seatViews).not.toHaveBeenCalled();
      } finally {
        seatViews.mockRestore();
      }
    });

    it('should report ENGINE_ERROR when continueFlow throws', () => {
      const throwingRunner = new GameRunner({
        GameClass: ThrowingFlowGame,
        gameType: 'throwing-flow-game',
        gameOptions: { playerCount: 1, seed: 'test' },
      });
      throwingRunner.start();

      const result = throwingRunner.performAction('trigger', 1, {});

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.ENGINE_ERROR);
      expect(result.error).toContain('Kaboom');
      expect(result.error).not.toContain(' at ');
      expect(result.error).not.toMatch(/\.ts:\d+/);
    });

    it('should report ACTION_EXECUTION_ERROR when flowState.actionError is set', () => {
      runner.start();

      const result = runner.performAction('nonexistent-action', 1, {});

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.ACTION_EXECUTION_ERROR);
      expect(result.error).toContain('nonexistent-action');
    });

    it('reports a refusal that named no error as a FAILURE, not a success (#90)', () => {
      const refusingRunner = new GameRunner({
        GameClass: MisdeclaredRefusalGame,
        gameType: 'misdeclared-refusal-game',
        gameOptions: { playerCount: 1, seed: 'test' },
      });
      refusingRunner.start();

      const result = refusingRunner.performAction('refuse', 1, {});

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.ACTION_EXECUTION_ERROR);
      expect(result.error).toContain('refuse');
      expect(refusingRunner.actionHistory).toHaveLength(0);
    });

    it('treats an EMPTY error the same way -- it is as unreadable as none (#90)', () => {
      const refusingRunner = new GameRunner({
        GameClass: MisdeclaredRefusalGame,
        gameType: 'misdeclared-refusal-game',
        gameOptions: { playerCount: 1, seed: 'test' },
      });
      refusingRunner.start();

      const result = refusingRunner.performAction('refuseSilently', 1, {});

      expect(result.success).toBe(false);
      expect(result.error).toContain('refuseSilently');
      expect(refusingRunner.actionHistory).toHaveLength(0);
    });

    it('WR-02: records the committed action in history when the flow halts on an unmatched switchOn value', () => {
      const haltingRunner = new GameRunner({
        GameClass: UnmatchedSwitchGame,
        gameType: 'unmatched-switch-game',
        gameOptions: { playerCount: 1, seed: 'test' },
      });
      haltingRunner.start();

      const result = haltingRunner.performAction('setMode', 1, {});

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.ENGINE_ERROR);
      expect(result.error).toContain('halted');
      expect(result.error).toContain('no matching case');

      expect(haltingRunner.game.mode).toBe('unexpected');
      expect(haltingRunner.actionHistory).toHaveLength(1);
      expect(haltingRunner.actionHistory[0]).toMatchObject({ name: 'setMode' });
    });

    it('ENG-03: a failing simultaneous action returns {success:false} and is NOT recorded in actionHistory', () => {
      const simRunner = new GameRunner({
        GameClass: SimultaneousTestGame,
        gameType: 'simultaneous-test-game',
        gameOptions: { playerCount: 3, seed: 'test' },
      });
      simRunner.start();

      expect(simRunner.actionHistory).toHaveLength(0);

      const result = simRunner.performAction('test', 1, { choice: 'z' });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(simRunner.actionHistory).toHaveLength(0);
    });
  });

  describe('snapshots', () => {
    let runner: GameRunner<TestGame>;

    beforeEach(() => {
      runner = new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
      });
      runner.start();
    });

    it('should create a snapshot', () => {
      runner.performAction('draw', 1, {});

      const snapshot = runner.getSnapshot();

      expect(snapshot.gameType).toBe('test-game');
      expect(snapshot.actionHistory).toHaveLength(1);
      expect(snapshot.seed).toBe('test');
    });

    it('should get player views', () => {
      const view = runner.getPlayerView(1);

      expect(view.player).toBe(1);
      expect(view.flowState?.isMyTurn).toBe(true);
    });

    it('should get all player views', () => {
      const views = runner.getAllPlayerViews();

      expect(views).toHaveLength(2);
      expect(views[0].flowState?.isMyTurn).toBe(true);
      expect(views[1].flowState?.isMyTurn).toBe(false);
    });

    it('persists a direct tree mutation (not recorded in action history) across fromSnapshot', () => {
      const card = runner.game.deck.first(Card)!;
      const cardId = card.id;
      const hand = runner.game.hands[0];
      card.putInto(hand);
      expect(runner.actionHistory).toHaveLength(0);

      const snapshot = runner.getSnapshot();
      const restored = GameRunner.fromSnapshot(snapshot, TestGame);

      expect(restored.game.hands[0].all(Card).some(c => c.id === cardId)).toBe(true);
      expect(restored.game.deck.all(Card).some(c => c.id === cardId)).toBe(false);
    });
  });

  describe('fromSnapshot is state-authoritative (no replay)', () => {
    it('restores the seeded RNG so the next random() draw matches the live game', () => {
      const runner = new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'rng-test' },
      });
      runner.start();

      for (let i = 0; i < 5; i++) runner.game.random();

      const snapshot = runner.getSnapshot();
      expect(snapshot.randomState).toBe(runner.game.getRandomState());

      const restored = GameRunner.fromSnapshot(snapshot, TestGame);

      expect(restored.game.random()).toBe(runner.game.random());
      expect(restored.game.random()).toBe(runner.game.random());
    });

    it('keeps the authoritative flow position instead of re-deriving it from actionHistory', () => {
      const runner = new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'auth-test' },
      });
      runner.start();
      runner.performAction('draw', 1, {});
      expect(runner.game.getFlowState()?.currentPlayer).toBe(2);

      const snapshot = runner.getSnapshot();

      // An action invalid to replay from here: restore must position from state, not by replaying history.
      snapshot.actionHistory.push({ ...snapshot.actionHistory[0] });

      const restored = GameRunner.fromSnapshot(snapshot, TestGame);
      const fs = restored.game.getFlowState();
      expect(fs?.currentPlayer).toBe(2);
      expect(fs?.awaitingInput).toBe(true);
      expect(restored.actionHistory).toHaveLength(2);
    });

    it('restores a pending-action-gated flow (selection-step mutations) without throwing', async () => {
      const session = createHeadlessSession(collectFixtureDefinition, { playerCount: 1, seed: 't' });
      await session.start();

      const explore = succeeded(await session.send(1, {
        type: 'action', actionName: 'explore', player: 1, args: {},
      }));

      const before = succeeded(await session.send(1, {
        type: 'resolveChoices', actionName: 'collect', player: 1, selectionName: 'item', args: {},
      }));
      const itemsBefore = (before.validElements as Array<{ id: number }>) ?? [];
      const firstId = itemsBefore[0].id;

      const step = succeeded(await session.send(1, {
        type: 'selectionStep',
        player: 1,
        selectionName: 'item',
        value: firstId,
        actionName: 'collect',
      }));
      expect(step.success).toBe(true);

      const snapshot = step.snapshot as GameStateSnapshot;

      const restored = GameRunner.fromSnapshot(snapshot, CollectGame);

      expect(restored.game.getFlowState()).toBeDefined();
      const stashCount = restored.game.room.stash.all(Equipment).length;
      const heldCount = restored.game.held.all(Equipment).length;
      expect(stashCount).toBe(itemsBefore.length - 1);
      expect(heldCount).toBe(1);
    });
  });

  describe('checkpoint restore', () => {
    it('restores authoritatively from a checkpoint', () => {
      const runner = new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'cp2' },
      });
      runner.start();
      runner.performAction('draw', 1, {});
      runner.performAction('pass', 2, {});

      const handCountBefore = runner.game.hands[0].count(Card);
      const snapshot = runner.getSnapshot();

      const restored = GameRunner.fromSnapshot(snapshot, TestGame);
      expect(restored.actionHistory).toHaveLength(2);
      expect(restored.game.hands[0].count(Card)).toBe(handCountBefore);
      expect(restored.getFlowState()).toBeDefined();
    });
  });

  describe('checkpoint payload (F17)', () => {
    it('does not embed actionHistory or gameOptions in any per-action checkpoint', () => {
      const runner = new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'f17' },
        checkpoints: { history: 'full' },
      });
      runner.start();

      for (const [action, seat] of [['draw', 1], ['pass', 2], ['draw', 1], ['pass', 2]] as const) {
        expect(runner.performAction(action, seat, {}).success).toBe(true);
        runner.captureCheckpoint();
      }

      const snapshot = runner.getSnapshot();
      const window = snapshot.actionCheckpoints!;
      const checkpoints = [...window.older, window.head];
      expect(checkpoints.length).toBeGreaterThan(1);

      let totalEmbeddedActionEntries = 0;
      for (const checkpoint of checkpoints) {
        expect('actionHistory' in checkpoint).toBe(false);
        expect('gameOptions' in checkpoint).toBe(false);
        expect('gameType' in checkpoint).toBe(false);
        expect('seed' in checkpoint).toBe(false);
        expect('actionCheckpoints' in checkpoint).toBe(false);
        totalEmbeddedActionEntries +=
          (checkpoint as { actionHistory?: unknown[] }).actionHistory?.length ?? 0;
      }
      expect(totalEmbeddedActionEntries).toBe(0);
    });

    it('fromCheckpoint rehydrates the history prefix and restores the tree authoritatively', () => {
      const runner = new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'f17b' },
        // Full history: this restores at every earlier index, not only the turn start.
        checkpoints: { history: 'full' },
      });
      runner.start();

      const handAfter: number[] = [runner.game.hands[0].count(Card)];
      for (const [action, seat] of [['draw', 1], ['pass', 2], ['draw', 1]] as const) {
        expect(runner.performAction(action, seat, {}).success).toBe(true);
        runner.captureCheckpoint();
        handAfter.push(runner.game.hands[0].count(Card));
      }

      const snapshot = runner.getSnapshot();

      for (let k = 0; k < handAfter.length; k++) {
        const restored = GameRunner.fromCheckpoint(snapshot, k, TestGame);
        expect(restored).not.toBeNull();
        expect(restored!.actionHistory).toHaveLength(k);
        expect(restored!.game.hands[0].count(Card)).toBe(handAfter[k]);
        expect(restored!.getFlowState()).toBeDefined();
      }

      expect(GameRunner.fromCheckpoint(snapshot, 999, TestGame)).toBeNull();
    });
  });

  describe('checkpoint retention policy', () => {
    // LongGame turns are one action long, so the default keeps only the turn start; these use full history.
    function playedRunner(actions: number, checkpoints: RunnerCheckpointPolicy = { history: 'full' }) {
      const runner = new GameRunner({
        GameClass: LongGame,
        gameType: 'long-game',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'retain' },
        checkpoints,
      });
      runner.start();
      for (let i = 0; i < actions; i++) {
        expect(runner.performAction('pass', (i % 2) + 1, {}).success).toBe(true);
        runner.captureCheckpoint();
      }
      return runner;
    }

    it('keeps only the checkpoints back to the current turn start by default (#504)', () => {
      const snapshot = playedRunner(12, {}).getSnapshot();
      expect(snapshot.actionCheckpoints!.baseIndex).toBe(12);
      expect(checkpointCount(snapshot.actionCheckpoints!)).toBe(1);
    });

    it('retains one checkpoint per action with full history — the growth the default bounds', () => {
      const snapshot = playedRunner(12).getSnapshot();
      expect(snapshot.actionCheckpoints).toBeDefined();
      expect(snapshot.actionCheckpoints!.baseIndex).toBe(0);
      expect(checkpointCount(snapshot.actionCheckpoints!)).toBe(13);
    });

    it('keeps only the most recent `max`, dropping the oldest first', () => {
      const snapshot = playedRunner(12, { history: 'full', max: 4 }).getSnapshot();
      const window = snapshot.actionCheckpoints!;
      expect(checkpointCount(window)).toBe(4);
      expect(window.baseIndex).toBe(9);
    });

    it('holds the snapshot flat as the game runs long — the actual fix', () => {
      const short = JSON.stringify(playedRunner(10, { history: 'full', max: 5 }).getSnapshot()).length;
      const long = JSON.stringify(playedRunner(60, { history: 'full', max: 5 }).getSnapshot()).length;
      // actionHistory still grows per action, but the tree-sized term is capped.
      expect(long).toBeLessThan(short * 1.5);

      const unbounded = JSON.stringify(playedRunner(60).getSnapshot()).length;
      expect(unbounded).toBeGreaterThan(short * 4);
    });

    it('pays nothing for the dropped range — no holes, no nulls', () => {
      const serialized = JSON.stringify(playedRunner(40, { history: 'full', max: 3 }).getSnapshot());
      const window = JSON.parse(serialized).actionCheckpoints;
      expect(checkpointCount(window)).toBe(3);
      expect([...window.older, window.head].every((e: unknown) => e !== null)).toBe(true);
    });

    it('restores within the retained window and refuses below it, with an actionable reason', () => {
      const snapshot = playedRunner(12, { history: 'full', max: 4 }).getSnapshot();

      const restored = GameRunner.fromCheckpoint(snapshot, 10, LongGame, { checkpoints: { max: 4 } });
      expect(restored).not.toBeNull();
      expect(restored!.actionHistory).toHaveLength(10);

      expect(GameRunner.fromCheckpoint(snapshot, 2, LongGame)).toBeNull();
      const why = describeCheckpointAbsence(snapshot.actionCheckpoints, 2, 'debug', 'full');
      expect(why).toContain('older than');
      expect(why).toContain('checkpoints: { max }');
      expect(why).toContain('action 2');
      expect(why).not.toContain('start of the current turn');

      const turn = describeCheckpointAbsence(snapshot.actionCheckpoints, 2, 'debug', 'turn');
      expect(turn).toContain('start of the current turn');
      expect(turn).toContain('fullHistory');

      const never = describeCheckpointAbsence(snapshot.actionCheckpoints, 999, 'debug', 'full');
      expect(never).toContain('no checkpoint was captured');
      expect(never).not.toContain('older than');
    });

    it('tells a seat the same cause and fix with no action index or count in it (#449)', () => {
      const snapshot = playedRunner(12, { history: 'full', max: 4 }).getSnapshot();
      const pruned = describeCheckpointAbsence(snapshot.actionCheckpoints, 2, 'seat', 'turn');
      expect(pruned).toContain('older than');
      expect(pruned).toContain('checkpoints: { max }');
      expect(pruned).not.toContain('start of the current turn');
      const never = describeCheckpointAbsence(snapshot.actionCheckpoints, 999, 'seat', 'turn');
      expect(never).toContain('no checkpoint was captured');
      for (const text of [pruned, never]) expect(text).not.toMatch(/\d/);
    });

    it('carries the policy through a snapshot round-trip', () => {
      // The policy is not persisted; every restore must re-supply it or retention goes unbounded.
      let snapshot = playedRunner(12, { history: 'full', max: 4 }).getSnapshot();
      for (let round = 0; round < 3; round++) {
        const runner = GameRunner.fromSnapshot(snapshot, LongGame, { checkpoints: { history: 'full', max: 4 } });
        expect(runner.performAction('pass', (runner.actionHistory.length % 2) + 1, {}).success).toBe(true);
        snapshot = runner.getSnapshot();
        expect(checkpointCount(snapshot.actionCheckpoints!)).toBe(4);
      }
    });

    it('captures nothing at all when disabled, and says so when undo is attempted', () => {
      const snapshot = playedRunner(8, { enabled: false }).getSnapshot();
      expect(snapshot.actionCheckpoints).toBeUndefined();
      expect(GameRunner.fromCheckpoint(snapshot, 4, LongGame)).toBeNull();
      expect(describeCheckpointAbsence(snapshot.actionCheckpoints, 4, 'debug', 'turn')).toContain('enabled: false');
    });

    it('rejects a max below 1 rather than silently retaining nothing', () => {
      expect(() => new GameRunner({
        GameClass: TestGame,
        gameType: 'test-game',
        gameOptions: { playerCount: 2 },
        checkpoints: { max: 0 },
      })).toThrow(/at least 1/);
    });

    it('rebuilds its window at the current action count when a snapshot carries none', () => {
      const snapshot = playedRunner(6, { enabled: false }).getSnapshot();

      const restored = GameRunner.fromSnapshot(snapshot, LongGame);
      const next = restored.getSnapshot();
      expect(next.actionCheckpoints!.baseIndex).toBe(6);
      expect(checkpointCount(next.actionCheckpoints!)).toBe(1);
      expect(JSON.stringify(next.actionCheckpoints)).not.toContain('null');
    });

    it('sheds an inherited window when the policy is disabled, so turning checkpoints off is a fix that works', () => {
      // captureCheckpoint returns before pruning when off, so an inherited window would never be dropped.
      const grown = playedRunner(12).getSnapshot();
      expect(checkpointCount(grown.actionCheckpoints!)).toBe(13);

      const restored = GameRunner.fromSnapshot(grown, LongGame, {
        checkpoints: { enabled: false },
      });
      const next = restored.getSnapshot();
      expect(next.actionCheckpoints).toBeUndefined();

      expect(restored.performAction('pass', 1, {}).success).toBe(true);
      expect(restored.getSnapshot().actionCheckpoints).toBeUndefined();

      expect(JSON.stringify(next).length).toBeLessThan(JSON.stringify(grown).length);
    });

    it('still inherits the window when the policy is re-enabled', () => {
      const grown = playedRunner(12).getSnapshot();
      const restored = GameRunner.fromSnapshot(grown, LongGame, { checkpoints: { history: 'full' } });
      expect(checkpointCount(restored.getSnapshot().actionCheckpoints!)).toBe(13);
    });
  });
});
