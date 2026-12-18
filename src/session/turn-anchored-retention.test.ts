import { describe, expect, it } from 'vitest';

import {
  Action,
  Card as BaseCard,
  Game,
  Player,
  Space,
  actionStep,
  eachPlayer,
  execute,
  flowBoundaryKey,
  ifThen,
  loop,
  sequence,
  simultaneousActionStep,
  type BoundaryKeyState,
  type GameOptions,
  checkpointCount,
} from '../engine/index.js';
import type { GameStateSnapshot } from '../runtime/index.js';
import { runnerFromSnapshot } from './runner-from-snapshot.js';
import { executeOp, type ExecuteOpHostOptions, type GameDefinitionLike } from './stateless-ops.js';
import type { PlayerGameState } from './types.js';
import { succeeded } from './op-result.test-helper.js';
import { undoRefusal } from './utils.js';
import { snapshotFlowState } from '../engine/utils/index.js';

const ACTIONS_PER_TURN = 3;
const SEATS = 3;

class Token extends BaseCard<ShortTurnGame> {}
class Board extends Space<ShortTurnGame> {}

class ShortTurnGame extends Game<ShortTurnGame, Player> {
  steps = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Token, Board]);
    const board = this.create(Board, 'board');
    for (let i = 0; i < 30; i++) board.create(Token, `token-${i}`);
    this.registerAction(
      Action.create('step').execute(() => {
        this.steps += 1;
      }),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 10_000,
        do: eachPlayer({ do: actionStep({ actions: ['step'], maxMoves: ACTIONS_PER_TURN }) }),
      }),
    });
  }
}

const shortTurns: GameDefinitionLike = {
  gameClass: ShortTurnGame,
  gameType: 'short-turns',
  minPlayers: SEATS,
  maxPlayers: SEATS,
};

const options = { playerCount: SEATS, seed: 'turn-anchored' };

interface Table {
  snapshot: GameStateSnapshot;
  views: unknown[];
}

async function start(def: GameDefinitionLike, host?: ExecuteOpHostOptions): Promise<Table> {
  const result = succeeded(await executeOp(def, options, null, null, { type: 'start' }, host));
  return { snapshot: result.snapshot, views: result.playerViews };
}

function currentSeat(table: Table): number {
  return snapshotFlowState(table.snapshot)!.currentPlayer as number;
}

function moveCountOf(table: Table): number {
  return snapshotFlowState(table.snapshot)!.moveCount as number;
}

function canUndo(table: Table, seat: number): boolean {
  return (table.views[seat - 1] as { state: PlayerGameState }).state.canUndo === true;
}

async function step(def: GameDefinitionLike, table: Table, host?: ExecuteOpHostOptions): Promise<Table> {
  const result = succeeded(
    await executeOp(
      def,
      options,
      table.snapshot,
      null,
      {
        type: 'action',
        actionName: 'step',
        player: currentSeat(table),
        args: {},
        boundaryKey: flowBoundaryKey(snapshotFlowState(table.snapshot) as BoundaryKeyState),
      },
      host,
    ),
  );
  return { snapshot: result.snapshot, views: result.playerViews };
}

async function play(def: GameDefinitionLike, actions: number, host?: ExecuteOpHostOptions): Promise<Table> {
  let table = await start(def, host);
  for (let i = 0; i < actions; i++) table = await step(def, table, host);
  return table;
}

describe('#504: turn-anchored checkpoint retention', () => {
  it('a game with no policy keeps only the checkpoints back to the turn start, across 500 actions', async () => {
    let table = await start(shortTurns);
    for (let i = 0; i < 500; i++) {
      table = await step(shortTurns, table);
      const history = table.snapshot.actionHistory.length;
      const turnStart = history - moveCountOf(table);
      const window = table.snapshot.actionCheckpoints!;
      expect(window.baseIndex).toBe(turnStart);
      expect(checkpointCount(window)).toBe(history - turnStart + 1);
      expect(canUndo(table, currentSeat(table))).toBe(moveCountOf(table) > 0);
    }
    expect(table.snapshot.actionHistory).toHaveLength(500);
  });

  it('every seat can still undo its own turn after 500 actions', async () => {
    // 500 actions leaves seat 2 two actions into its turn (500 = 166 * 3 + 2)
    let table = await play(shortTurns, 500);
    const seat = currentSeat(table);
    expect(moveCountOf(table)).toBe(2);

    const undo = succeeded(await executeOp(shortTurns, options, table.snapshot, null, { type: 'undo', player: seat }));
    table = { snapshot: undo.snapshot, views: undo.playerViews };
    expect(table.snapshot.actionHistory).toHaveLength(498);
    expect(currentSeat(table)).toBe(seat);

    for (let i = 0; i < ACTIONS_PER_TURN; i++) table = await step(shortTurns, table);
    for (let turn = 0; turn < SEATS; turn++) {
      const acting = currentSeat(table);
      const before = table.snapshot.actionHistory.length;
      table = await step(shortTurns, table);
      expect(canUndo(table, acting)).toBe(true);
      const back = succeeded(
        await executeOp(shortTurns, options, table.snapshot, null, { type: 'undo', player: acting }),
      );
      table = { snapshot: back.snapshot, views: back.playerViews };
      expect(table.snapshot.actionHistory).toHaveLength(before);
      for (let i = 0; i < ACTIONS_PER_TURN; i++) table = await step(shortTurns, table);
    }
  });

  it('the saved game stops growing with the action count', async () => {
    const short = (await play(shortTurns, 30)).snapshot.actionCheckpoints!;
    const long = (await play(shortTurns, 300)).snapshot.actionCheckpoints!;
    // 30 and 300 are whole rounds, so the windows hold equal trees and differ only by counter digits
    expect(checkpointCount(long)).toBe(checkpointCount(short));
    expect(JSON.stringify(long).length).toBeLessThan(JSON.stringify(short).length * 1.01);
  });

  it('a turn longer than `max` is still capped by it', async () => {
    const capped: GameDefinitionLike = { ...shortTurns, gameType: 'short-turns-capped', checkpoints: { max: 2 } };
    const table = await play(capped, 2);
    expect(moveCountOf(table)).toBe(2);
    const window = table.snapshot.actionCheckpoints!;
    expect(checkpointCount(window)).toBe(2);
    expect(window.baseIndex).toBe(1);
    const seat = currentSeat(table);
    expect(canUndo(table, seat)).toBe(false);
    const undo = await executeOp(capped, options, table.snapshot, null, { type: 'undo', player: seat });
    expect(undo.success).toBe(false);
  });

  it('a session with full history keeps every checkpoint', async () => {
    const table = await play(shortTurns, 20, { fullHistory: true });
    const window = table.snapshot.actionCheckpoints!;
    expect(window.baseIndex).toBe(0);
    expect(checkpointCount(window)).toBe(21);
  });

  it('debugging alone does not keep full history: time travel behind the turn is refused with the reason', async () => {
    const debug = { debug: true };
    const table = await play(shortTurns, 20, debug);
    expect(table.snapshot.actionCheckpoints!.baseIndex).toBe(18);
    const at = await executeOp(shortTurns, options, table.snapshot, null, { type: 'debugStateAt', actionIndex: 1, player: 1 }, debug);
    expect(at.success).toBe(false);
    expect(at.success ? '' : at.error).toMatch(/action 1 is older than .*start of the current turn.*fullHistory/);
  });

  it('a debug session with full history reaches the first action', async () => {
    const dev = { debug: true, fullHistory: true };
    const table = await play(shortTurns, 20, dev);
    expect(checkpointCount(table.snapshot.actionCheckpoints!)).toBe(21);
    succeeded(
      await executeOp(shortTurns, options, table.snapshot, null, { type: 'debugStateAt', actionIndex: 1, player: 1 }, dev),
    );
  });

  it('`max` still caps a full-history session', async () => {
    const capped: GameDefinitionLike = { ...shortTurns, gameType: 'short-turns-capped', checkpoints: { max: 4 } };
    const table = await play(capped, 20, { fullHistory: true });
    expect(checkpointCount(table.snapshot.actionCheckpoints!)).toBe(4);
  });

  it('a simultaneous step keeps the whole step: seat A undoes, then seat B undoes', async () => {
    let table = await startTwoSeats(simultaneous);
    table = await act(simultaneous, table, 'prepare');
    table = await act(simultaneous, table, 'prepare');
    table = await order(table, 2);
    table = await order(table, 1);
    table = await order(table, 1);
    const window = table.snapshot.actionCheckpoints!;
    expect(window.baseIndex).toBe(2);
    expect(checkpointCount(window)).toBe(4);

    table = await undo(simultaneous, table, 1);
    expect(table.snapshot.actionHistory.map((entry) => entry.player)).toEqual([1, 2, 2]);
    table = await undo(simultaneous, table, 2);
    expect(table.snapshot.actionHistory).toHaveLength(2);
  });

  it("a turnScope: 'continue' run keeps the whole turn across re-entered steps", async () => {
    let table = await startTwoSeats(continuedTurns);
    table = await act(continuedTurns, table, 'end');
    for (let i = 0; i < 3; i++) table = await act(continuedTurns, table, 'step');
    expect(currentSeat(table)).toBe(2);
    const window = table.snapshot.actionCheckpoints!;
    expect(window.baseIndex).toBe(1);
    expect(checkpointCount(window)).toBe(4);
    expect(canUndo(table, 2)).toBe(true);

    table = await undo(continuedTurns, table, 2);
    expect(table.snapshot.actionHistory).toHaveLength(1);
    expect(currentSeat(table)).toBe(2);
  });
});

describe('#680: the window starts after the last point undo cannot cross', () => {
  async function refusedUndo(def: GameDefinitionLike, table: Table, seat: number): Promise<string> {
    const result = await executeOp(def, options2, table.snapshot, null, { type: 'undo', player: seat });
    expect(result.success).toBe(false);
    return result.success ? '' : result.error;
  }

  async function actAll(def: GameDefinitionLike, table: Table, actions: string[]): Promise<Table> {
    for (const actionName of actions) table = await act(def, table, actionName);
    return table;
  }

  it('a notUndoable action part way through a turn drops the checkpoints before it, and undo is still refused across it', async () => {
    let table = await actAll(commitTurns, await startTwoSeats(commitTurns), ['step', 'step', 'commit', 'step']);
    expect(currentSeat(table)).toBe(1);
    expect(moveCountOf(table)).toBe(4);
    const window = table.snapshot.actionCheckpoints!;
    expect(window.baseIndex).toBe(3);
    expect(checkpointCount(window)).toBe(2);
    expect(canUndo(table, 1)).toBe(false);
    expect(await refusedUndo(commitTurns, table, 1)).toMatch(/commit is marked notUndoable/);

    table = await actAll(commitTurns, table, ['end', 'step', 'step']);
    expect(currentSeat(table)).toBe(2);
    expect(table.snapshot.actionCheckpoints!.baseIndex).toBe(5);
    expect(canUndo(table, 2)).toBe(true);
    table = await undo(commitTurns, table, 2);
    expect(table.snapshot.actionHistory).toHaveLength(5);
    expect(currentSeat(table)).toBe(2);
  });

  it('an irreversible execute part way through a turn drops the checkpoints before it, and undo is still refused across it', async () => {
    let table = await actAll(commitTurns, await startTwoSeats(commitTurns), ['step', 'reveal', 'step']);
    expect(currentSeat(table)).toBe(1);
    expect(moveCountOf(table)).toBe(3);
    const window = table.snapshot.actionCheckpoints!;
    expect(window.baseIndex).toBe(2);
    expect(checkpointCount(window)).toBe(2);
    expect(canUndo(table, 1)).toBe(false);
    expect(await refusedUndo(commitTurns, table, 1)).toMatch(/irreversible/);

    table = await actAll(commitTurns, table, ['end', 'step']);
    expect(currentSeat(table)).toBe(2);
    expect(table.snapshot.actionCheckpoints!.baseIndex).toBe(4);
    table = await undo(commitTurns, table, 2);
    expect(table.snapshot.actionHistory).toHaveLength(4);
    expect(currentSeat(table)).toBe(2);
  });

  it('a simultaneous step drops the checkpoints before a notUndoable action, and the seat after it still undoes to its run', async () => {
    let table = await startTwoSeats(simultaneous);
    table = await act(simultaneous, table, 'prepare');
    table = await act(simultaneous, table, 'prepare');
    table = await order(table, 1);
    table = await order(table, 2, 'commit');
    table = await order(table, 1);
    table = await order(table, 1);
    const window = table.snapshot.actionCheckpoints!;
    expect(window.baseIndex).toBe(4);
    expect(checkpointCount(window)).toBe(3);

    expect(canUndo(table, 1)).toBe(true);
    table = await undo(simultaneous, table, 1);
    expect(table.snapshot.actionHistory.map((entry) => entry.player)).toEqual([1, 2, 1, 2]);
    expect(canUndo(table, 2)).toBe(false);
    expect(await refusedUndo(simultaneous, table, 2)).toMatch(/commit is marked notUndoable/);
  });

  it('a step made only of notUndoable actions keeps one checkpoint, and every seat is refused', async () => {
    let table = await startTwoSeats(simultaneous);
    table = await act(simultaneous, table, 'prepare');
    table = await act(simultaneous, table, 'prepare');
    for (const seat of [1, 2, 1, 2]) {
      table = await order(table, seat, 'commit');
      const window = table.snapshot.actionCheckpoints!;
      expect(window.baseIndex).toBe(table.snapshot.actionHistory.length);
      expect(checkpointCount(window)).toBe(1);

      const other = seat === 1 ? 2 : 1;
      expect(canUndo(table, seat)).toBe(false);
      expect(await refusedUndo(simultaneous, table, seat)).toMatch(/commit is marked notUndoable/);
      expect(canUndo(table, other)).toBe(false);
      expect(await refusedUndo(simultaneous, table, other)).toBe('No actions to undo');
    }
  });

  it('a session with full history still keeps the checkpoints before a notUndoable action', async () => {
    let table = envelope(succeeded(await executeOp(commitTurns, options2, null, null, { type: 'start' }, { fullHistory: true })));
    for (const actionName of ['step', 'commit', 'step']) {
      table = envelope(succeeded(await executeOp(commitTurns, options2, table.snapshot, null, {
        type: 'action',
        actionName,
        player: currentSeat(table),
        args: {},
        boundaryKey: flowBoundaryKey(snapshotFlowState(table.snapshot) as BoundaryKeyState),
      }, { fullHistory: true })));
    }
    expect(table.snapshot.actionCheckpoints!.baseIndex).toBe(0);
    expect(checkpointCount(table.snapshot.actionCheckpoints!)).toBe(4);
  });
});

describe('#683: the retained window and the undo refusal agree on the floor', () => {
  function smallestAllowedTarget(def: GameDefinitionLike, table: Table): number {
    // 'allowed' is what executeOp runs with when the host sets no policy
    const runner = runnerFromSnapshot(table.snapshot, { ...def, randomness: 'allowed' });
    const length = runner.actionHistory.length;
    for (let target = length - moveCountOf(table); target < length; target++) {
      if (undoRefusal({ runner, turnStartActionIndex: target, fenceRandomRewind: false }) === undefined) return target;
    }
    return length;
  }

  function picker(seed: number): (choices: readonly string[]) => string {
    let state = seed;
    return (choices) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return choices[(state >>> 16) % choices.length];
    };
  }

  it('across generated turns of steps, notUndoable commits and irreversible reveals', async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const pick = picker(seed);
      let table = await startTwoSeats(commitTurns);
      for (let i = 0; i < 12; i++) {
        table = await act(commitTurns, table, pick(['step', 'step', 'commit', 'reveal', 'end']));
        expect(smallestAllowedTarget(commitTurns, table), `seed ${seed}, action ${i}`).toBe(
          table.snapshot.actionCheckpoints!.baseIndex,
        );
      }
    }
  });

  it('across generated simultaneous steps, including steps of only notUndoable actions', async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const pick = picker(seed);
      let table = await startTwoSeats(simultaneous);
      table = await act(simultaneous, table, 'prepare');
      table = await act(simultaneous, table, 'prepare');
      for (let i = 0; i < 10; i++) {
        table = await order(table, Number(pick(['1', '2'])), pick(['order', 'commit']));
        expect(smallestAllowedTarget(simultaneous, table), `seed ${seed}, action ${i}`).toBe(
          table.snapshot.actionCheckpoints!.baseIndex,
        );
      }
    }
  });
});

class CommitTurnGame extends Game<CommitTurnGame, Player> {
  turnEnded = false;
  revealPending = false;

  constructor(gameOptions: GameOptions) {
    super(gameOptions);
    this.registerAction(Action.create('step').execute(() => {}));
    this.registerAction(Action.create('commit').notUndoable().execute(() => {}));
    this.registerAction(
      Action.create('reveal').execute(() => {
        this.revealPending = true;
      }),
    );
    this.registerAction(
      Action.create('end').execute(() => {
        this.turnEnded = true;
      }),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 100,
        do: eachPlayer({
          do: sequence(
            execute(() => {
              this.turnEnded = false;
            }),
            loop({
              while: () => !this.turnEnded,
              maxIterations: 20,
              do: sequence(
                actionStep({ name: 'act', actions: ['step', 'commit', 'reveal', 'end'], turnScope: 'continue' }),
                ifThen({
                  condition: () => this.revealPending,
                  then: execute(() => {
                    this.revealPending = false;
                  }, { irreversible: true }),
                }),
              ),
            }),
          ),
        }),
      }),
    });
  }
}

const commitTurns: GameDefinitionLike = {
  gameClass: CommitTurnGame,
  gameType: 'commit-turns',
  minPlayers: 2,
  maxPlayers: 2,
};

class OrdersGame extends Game<OrdersGame, Player> {
  constructor(gameOptions: GameOptions) {
    super(gameOptions);
    this.registerAction(Action.create('prepare').execute(() => {}));
    this.registerAction(Action.create('order').execute(() => {}));
    this.registerAction(Action.create('commit').notUndoable().execute(() => {}));
    this.setFlow({
      root: sequence(
        eachPlayer({ do: actionStep({ actions: ['prepare'] }) }),
        simultaneousActionStep({
          name: 'orders',
          players: () => this.players,
          actions: ['order', 'commit'],
          playerDone: () => false,
          allDone: () => false,
        }),
      ),
    });
  }
}

const simultaneous: GameDefinitionLike = { gameClass: OrdersGame, gameType: 'orders', minPlayers: 2, maxPlayers: 2 };

class ContinuedTurnGame extends Game<ContinuedTurnGame, Player> {
  turnEnded = false;

  constructor(gameOptions: GameOptions) {
    super(gameOptions);
    this.registerAction(Action.create('step').execute(() => {}));
    this.registerAction(
      Action.create('end').execute(() => {
        this.turnEnded = true;
      }),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 100,
        do: eachPlayer({
          do: sequence(
            execute(() => {
              this.turnEnded = false;
            }),
            loop({
              while: () => !this.turnEnded,
              maxIterations: 20,
              do: actionStep({ name: 'act', actions: ['step', 'end'], turnScope: 'continue' }),
            }),
          ),
        }),
      }),
    });
  }
}

const continuedTurns: GameDefinitionLike = {
  gameClass: ContinuedTurnGame,
  gameType: 'continued-turns',
  minPlayers: 2,
  maxPlayers: 2,
};

const options2 = { playerCount: 2, seed: 'turn-anchored' };

async function startTwoSeats(def: GameDefinitionLike): Promise<Table> {
  return envelope(succeeded(await executeOp(def, options2, null, null, { type: 'start' })));
}

function envelope(result: { snapshot: GameStateSnapshot; playerViews: unknown[] }): Table {
  return { snapshot: result.snapshot, views: result.playerViews };
}

async function act(def: GameDefinitionLike, table: Table, actionName: string): Promise<Table> {
  return envelope(succeeded(await executeOp(def, options2, table.snapshot, null, {
    type: 'action',
    actionName,
    player: currentSeat(table),
    args: {},
    boundaryKey: flowBoundaryKey(snapshotFlowState(table.snapshot) as BoundaryKeyState),
  })));
}

async function order(table: Table, seat: number, actionName = 'order'): Promise<Table> {
  return envelope(succeeded(await executeOp(simultaneous, options2, table.snapshot, null, {
    type: 'action',
    actionName,
    player: seat,
    args: {},
    boundaryKey: flowBoundaryKey(snapshotFlowState(table.snapshot) as BoundaryKeyState),
  })));
}

async function undo(def: GameDefinitionLike, table: Table, seat: number): Promise<Table> {
  return envelope(succeeded(await executeOp(def, options2, table.snapshot, null, { type: 'undo', player: seat })));
}
