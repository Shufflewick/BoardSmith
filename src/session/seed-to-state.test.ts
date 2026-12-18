import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  loop,
  type GameOptions,
} from '../engine/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';
import { createTestGame } from '../testing/test-game.js';
import { succeeded } from './op-result.test-helper.js';
import { snapshotFlowState, snapshotTree, type GameStateSnapshot } from '../engine/utils/index.js';

class Token extends Piece<CounterGame> {}

class CounterGame extends Game<CounterGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    this.registerElements([Token]);

    const deck = this.create(Space, 'deck');
    this.create(Space, 'hand');
    for (let i = 0; i < 5; i++) {
      deck.create(Token, `token-${i}`);
    }

    this.registerAction(
      Action.create<CounterGame>('draw').execute((_args, ctx) => {
        const game = ctx.game as CounterGame;
        const deckSpace = game.first(Space, 'deck')!;
        const handSpace = game.first(Space, 'hand')!;
        const top = deckSpace.all(Token)[0];
        if (!top) return { success: false, error: 'Deck is empty' };
        top.putInto(handSpace);
        return { success: true };
      }),
    );

    // repeatUntil never true keeps the same actionStep open, so draw stays legal before and after a seeded load
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({
          actions: ['draw'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
        }),
      }),
    });
  }
}

const counterGameDef: GameDefinitionLike = {
  gameClass: CounterGame,
  gameType: 'counter',
  minPlayers: 1,
  maxPlayers: 4,
};

function deckCount(state: unknown): number {
  const children = (state as { children?: Array<{ name?: string; children?: unknown[] }> }).children ?? [];
  const deck = children.find((c) => c.name === 'deck');
  return (deck?.children ?? []).length;
}

function handCount(state: unknown): number {
  const children = (state as { children?: Array<{ name?: string; children?: unknown[] }> }).children ?? [];
  const hand = children.find((c) => c.name === 'hand');
  return (hand?.children ?? []).length;
}

const testGame = createTestGame(CounterGame, { playerCount: 1, seed: 'seed-to-state-fixture' });
testGame.doAction(1, 'draw');
testGame.doAction(1, 'draw');

const recordedSnapshot = JSON.parse(JSON.stringify(testGame.getSnapshot()));

const gameOptions = { playerCount: 1, seed: 'seed-to-state-fixture' };

describe('FEAT-01: seed-to-state PoC — deterministic load via executeOp start', () => {
  it('RECORD: the captured seed is a distinct mid-game state (2 tokens drawn, not a fresh 5/0 split)', () => {
    expect(deckCount(snapshotTree(recordedSnapshot))).toBe(3);
    expect(handCount(snapshotTree(recordedSnapshot))).toBe(2);
  });

  it('PASS-WITH seed: the loaded state matches the recorded element tree, flowState, and current player', async () => {
    const result = succeeded(await executeOp(
      counterGameDef,
      gameOptions,
      null,
      null,
      { type: 'start' },
      { seedSnapshot: recordedSnapshot },
    ));

    expect(result.success).toBe(true);
    const loadedSnapshot = result.snapshot as typeof recordedSnapshot;

    expect(snapshotTree(loadedSnapshot)).toEqual(snapshotTree(recordedSnapshot));

    // Compare meaningful flow fields only: fromSnapshot normalizes some frameData counters on every restore
    const recordedFlow = snapshotFlowState(recordedSnapshot) as {
      currentPlayer?: number;
      awaitingInput?: boolean;
      availableActions?: string[];
      moveCount?: number;
      position?: { path?: number[]; playerIndex?: number };
    };
    const loadedFlow = snapshotFlowState(loadedSnapshot) as typeof recordedFlow;
    expect(loadedFlow.currentPlayer).toBe(recordedFlow.currentPlayer);
    expect(loadedFlow.awaitingInput).toBe(recordedFlow.awaitingInput);
    expect(loadedFlow.availableActions).toEqual(recordedFlow.availableActions);
    expect(loadedFlow.moveCount).toBe(recordedFlow.moveCount);
    expect(loadedFlow.position?.path).toEqual(recordedFlow.position?.path);
    expect(loadedFlow.position?.playerIndex).toBe(recordedFlow.position?.playerIndex);

    expect((snapshotFlowState(result.snapshot) as { currentPlayer?: number })?.currentPlayer).toBe(1);

    expect(deckCount(snapshotTree(loadedSnapshot))).toBe(3);
    expect(handCount(snapshotTree(loadedSnapshot))).toBe(2);
  });

  it('PASS-WITH seed: the seeded game can take the next legal action from the recorded state', async () => {
    const started = succeeded(await executeOp(
      counterGameDef,
      gameOptions,
      null,
      null,
      { type: 'start' },
      { seedSnapshot: recordedSnapshot },
    ));
    expect(started.success).toBe(true);

    const drawn = succeeded(await executeOp(
      counterGameDef,
      gameOptions,
      started.snapshot,
      null,
      { type: 'action', actionName: 'draw', player: 1, args: {}, boundaryKey: boundaryKeyOf(started.snapshot) },
    ));

    expect(drawn.success).toBe(true);
    const nextState = snapshotTree(drawn.snapshot);
    expect(deckCount(nextState)).toBe(2);
    expect(handCount(nextState)).toBe(3);
  });

  it('FAIL-WITHOUT seed: a fresh start (no seed threaded) does NOT match the recorded mid-game state', async () => {
    const result = succeeded(await executeOp(
      counterGameDef,
      gameOptions,
      null,
      null,
      { type: 'start' },
      null,
    ));

    expect(result.success).toBe(true);
    const freshSnapshot = result.snapshot as typeof recordedSnapshot;

    expect(snapshotTree(freshSnapshot)).not.toEqual(snapshotTree(recordedSnapshot));
    expect(deckCount(snapshotTree(freshSnapshot))).toBe(5);
    expect(handCount(snapshotTree(freshSnapshot))).toBe(0);
  });

  it('LOAD-TWICE-IDENTICAL: loading the same seed twice yields byte-identical state (RNG randomState pinned)', async () => {
    const first = succeeded(await executeOp(
      counterGameDef,
      gameOptions,
      null,
      null,
      { type: 'start' },
      { seedSnapshot: recordedSnapshot },
    ));
    const second = succeeded(await executeOp(
      counterGameDef,
      gameOptions,
      null,
      null,
      { type: 'start' },
      { seedSnapshot: recordedSnapshot },
    ));

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    const { gameInstanceId: firstGame, ...firstState } = first.snapshot as GameStateSnapshot;
    const { gameInstanceId: secondGame, ...secondState } = second.snapshot as GameStateSnapshot;
    expect(firstState).toEqual(secondState);
    expect(firstGame).not.toBe(secondGame);

    const firstRandomState = (first.snapshot as { randomState?: unknown }).randomState;
    const secondRandomState = (second.snapshot as { randomState?: unknown }).randomState;
    expect(firstRandomState).toBeDefined();
    expect(firstRandomState).toEqual(secondRandomState);
  });
});
