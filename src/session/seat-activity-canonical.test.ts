import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  actionStep,
  loop,
  dueSeats,
  canSeatAct,
  availableActionsForSeat,
  type GameOptions,
  type FlowState,
} from '../engine/index.js';
import { createPlayerView } from '../engine/utils/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { succeeded } from './op-result.test-helper.js';

function sequentialState(currentPlayer: number, actions: string[]): FlowState {
  return {
    position: {} as FlowState['position'],
    complete: false,
    awaitingInput: true,
    currentPlayer,
    availableActions: actions,
  };
}

function simultaneousState(
  players: Array<{ playerIndex: number; availableActions: string[]; completed: boolean }>,
): FlowState {
  return {
    position: {} as FlowState['position'],
    complete: false,
    awaitingInput: true,
    awaitingPlayers: players,
  };
}

describe('canonical seat-activity predicates', () => {
  it('reports the sequential current player as the only due seat', () => {
    const fs = sequentialState(2, ['move']);
    expect(dueSeats(fs)).toEqual([2]);
    expect(canSeatAct(fs, 2)).toBe(true);
    expect(canSeatAct(fs, 1)).toBe(false);
    expect(availableActionsForSeat(fs, 2)).toEqual(['move']);
    expect(availableActionsForSeat(fs, 1)).toEqual([]);
  });

  it('reports every incomplete awaiting seat in simultaneous steps', () => {
    const fs = simultaneousState([
      { playerIndex: 1, availableActions: ['play'], completed: false },
      { playerIndex: 2, availableActions: ['play'], completed: true },
      { playerIndex: 3, availableActions: ['play'], completed: false },
    ]);
    expect(dueSeats(fs)).toEqual([1, 3]);
    expect(canSeatAct(fs, 1)).toBe(true);
    expect(canSeatAct(fs, 2)).toBe(false);
    expect(canSeatAct(fs, 3)).toBe(true);
    expect(availableActionsForSeat(fs, 1)).toEqual(['play']);
    expect(availableActionsForSeat(fs, 2)).toEqual([]);
  });

  it('reports no due seats when not awaiting input', () => {
    const fs: FlowState = {
      position: {} as FlowState['position'],
      complete: false,
      awaitingInput: false,
      currentPlayer: 1,
      availableActions: ['move'],
    };
    expect(dueSeats(fs)).toEqual([]);
    expect(canSeatAct(fs, 1)).toBe(false);
    expect(availableActionsForSeat(fs, 1)).toEqual([]);
  });

  it('treats undefined/null flow state as nobody can act', () => {
    expect(dueSeats(undefined)).toEqual([]);
    expect(canSeatAct(undefined, 1)).toBe(false);
    expect(availableActionsForSeat(null, 1)).toEqual([]);
  });
});

class PassGame extends Game<PassGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({ actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! }),
      }),
    });
  }
}

const passDef: GameDefinitionLike = {
  gameClass: PassGame,
  gameType: 'pass',
  minPlayers: 1,
  maxPlayers: 4,
};
const passOptions = { playerCount: 2, seed: 'seat-activity-seed' };

describe('debug action traces use the canonical predicate', () => {
  it('reports no flow-allowed actions for a seat that is not its turn', async () => {
    const start = succeeded(await executeOp(passDef, passOptions, null, null, { type: 'start' }));

    const seat1 = succeeded(await executeOp(passDef, passOptions, start.snapshot, null, {
      type: 'debugActionTraces',
      player: 1,
    }, { debug: true }));
    const flow1 = seat1.flowContext as { isMyTurn: boolean; flowAllowedActions: string[] };
    expect(flow1.isMyTurn).toBe(true);
    expect(flow1.flowAllowedActions).toEqual(['pass']);

    const seat2 = succeeded(await executeOp(passDef, passOptions, start.snapshot, null, {
      type: 'debugActionTraces',
      player: 2,
    }, { debug: true }));
    const flow2 = seat2.flowContext as { isMyTurn: boolean; flowAllowedActions: string[] };
    expect(flow2.isMyTurn).toBe(false);
    expect(flow2.flowAllowedActions).toEqual([]);
  });
});

describe('createPlayerView uses the canonical predicates (#498)', () => {
  // A restored checkpoint can carry awaitingPlayers while the flow no longer awaits input
  const leftover: FlowState = {
    position: {} as FlowState['position'],
    complete: false,
    awaitingInput: false,
    awaitingPlayers: [{ playerIndex: 1, availableActions: ['pass'], completed: false }],
  };

  function viewOf(flowState: FlowState, seat: number) {
    const game = new PassGame({ playerCount: 2, seed: 'view-seed' });
    game.getFlowState = () => flowState;
    return createPlayerView(game, seat);
  }

  it('agrees with canSeatAct when awaitingPlayers outlives awaitingInput', () => {
    const view = viewOf(leftover, 1);
    expect(view.flowState?.isMyTurn).toBe(canSeatAct(leftover, 1));
    expect(view.flowState?.availableActions).toEqual(availableActionsForSeat(leftover, 1));
  });

  it('gives a seat with no actions an empty list, as availableActionsForSeat does', () => {
    const fs = sequentialState(2, ['pass']);
    const view = viewOf(fs, 1);
    expect(view.flowState?.isMyTurn).toBe(false);
    expect(view.flowState?.availableActions).toEqual([]);
  });
});
