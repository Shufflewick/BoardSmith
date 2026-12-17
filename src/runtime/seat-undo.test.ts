import { describe, it, expect } from 'vitest';
import { Action, Game, Player, sequence, simultaneousActionStep, actionStep, execute, checkpointCount, type GameOptions } from '../engine/index.js';
import { snapshotTree } from '../engine/utils/index.js';
import { GameRunner, restoreEarlierSnapshot, type RunnerCheckpointPolicy } from './runner.js';
import { buildPlayerState, decideUndo } from '../session/utils.js';

class Seat extends Player<PlanGame, Seat> {
  placed = 0;
  confirmed = 0;
}

class PlanGame extends Game<PlanGame, Seat> {
  static PlayerClass = Seat;

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<PlanGame>('place').execute((_args, ctx) => {
        ctx.player.placed += 1;
        return { success: true, followUp: { action: 'confirm' } };
      }),
      Action.create<PlanGame>('confirm').execute((_args, ctx) => {
        ctx.player.confirmed += 1;
        return { success: true };
      }),
      Action.create<PlanGame>('pass').execute(() => ({ success: true })),
    );
    this.setFlow({
      root: sequence(
        simultaneousActionStep({ name: 'plan', actions: ['place'], seatUndo: true }),
        actionStep({ name: 'after', actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! }),
      ),
    });
  }
}

function runner(checkpoints?: RunnerCheckpointPolicy): GameRunner<PlanGame> {
  const r = new GameRunner({ GameClass: PlanGame, gameType: 'plan-game', gameOptions: { playerCount: 2, seed: 'seat-undo', elementIdKey: '0000000000001526' }, checkpoints });
  r.start();
  return r;
}

function act(r: GameRunner<PlanGame>, seat: number, action: string): void {
  const result = r.performAction(action, seat, {});
  expect(result.success, result.error).toBe(true);
}

const seat = (r: GameRunner<PlanGame>, n: number) => r.game.getPlayer(n)!;
const heldFollowUp = (r: GameRunner<PlanGame>, n: number) => r.getFlowState()?.followUps?.find((f) => f.seat === n)?.action;

describe('GameRunner per-seat undo (#1526)', () => {
  it('keeps every seat\'s undo across a debug panel edit (#1989 review F3)', () => {
    const r = runner();
    act(r, 1, 'place');
    act(r, 2, 'place');
    expect(r.applyDebugEdit({ type: 'shuffle', spaceId: r.game.id }).success).toBe(true);
    const restored = GameRunner.fromSnapshot(r.getSnapshot(), PlanGame);
    expect(decideUndo(restored, 1)).toMatchObject({ allowed: true, scope: 'seat' });
    expect(decideUndo(restored, 2)).toMatchObject({ allowed: true, scope: 'seat' });
  });

  it("puts back the follow-up the seat held before the action it takes back", () => {
    const r = runner();
    act(r, 1, 'place');
    act(r, 1, 'confirm');
    expect(heldFollowUp(r, 1)).toBeUndefined();
    r.undoSeatAction(1);
    expect(seat(r, 1).confirmed).toBe(0);
    expect(heldFollowUp(r, 1)).toBe('confirm');
    r.undoSeatAction(1);
    expect(seat(r, 1).placed).toBe(0);
    expect(heldFollowUp(r, 1)).toBeUndefined();
  });

  it('records the undo in the history, and a replay of that history reaches the same game', () => {
    const r = runner();
    act(r, 1, 'place');
    act(r, 2, 'place');
    r.undoSeatAction(1);
    act(r, 1, 'place');
    act(r, 1, 'confirm');
    expect(r.actionHistory.map((e) => ('name' in e ? e.name : e.kind))).toEqual(['place', 'place', 'seatUndo', 'place', 'confirm']);

    const replayed = GameRunner.replay(
      { GameClass: PlanGame, gameType: 'plan-game', gameOptions: { playerCount: 2, seed: 'seat-undo', elementIdKey: '0000000000001526' } },
      r.getSnapshot(),
    );
    expect(snapshotTree(replayed.getSnapshot())).toEqual(snapshotTree(r.getSnapshot()));
  });

  it('carries each seat\'s undo across a snapshot, and drops it once the step is over', () => {
    let r = runner();
    act(r, 1, 'place');
    act(r, 2, 'place');
    r = GameRunner.fromSnapshot(JSON.parse(JSON.stringify(r.getSnapshot())), PlanGame);
    expect(decideUndo(r, 1).allowed).toBe(true);
    r.undoSeatAction(1);
    expect(seat(r, 1).placed).toBe(0);
    expect(seat(r, 2).placed).toBe(1);
  });

  it('keeps no checkpoint behind the head while the step is open, however many actions it takes', () => {
    const r = runner();
    for (let i = 0; i < 6; i++) act(r, (i % 2) + 1, i % 4 < 2 ? 'place' : 'confirm');
    expect(checkpointCount(r.getSnapshot().actionCheckpoints)).toBe(1);
  });

  it("stops a seat's undo at the time its host closed its part of the step", () => {
    const r = runner();
    act(r, 1, 'place');
    act(r, 2, 'place');
    expect(r.closeExpiredHeldSeat(1, 'pass')).toBeDefined();
    expect(decideUndo(r, 1)).toMatchObject({ allowed: false, error: expect.stringContaining("seat 1's time ran out") });
    expect(decideUndo(r, 2).allowed).toBe(true);
  });

  it('keeps at most checkpoints.max undo steps for a seat, and says so', () => {
    const r = runner({ max: 2 });
    act(r, 1, 'place');
    act(r, 1, 'confirm');
    act(r, 1, 'place');
    r.undoSeatAction(1);
    r.undoSeatAction(1);
    expect(seat(r, 1).placed).toBe(1);
    expect(decideUndo(r, 1)).toMatchObject({ allowed: false, error: expect.stringContaining('at most 2 undo steps') });
  });

  it('offers no undo in a game that turns checkpoints off', () => {
    const r = runner({ enabled: false });
    act(r, 1, 'place');
    expect(decideUndo(r, 1)).toMatchObject({ allowed: false, error: expect.stringContaining('Cannot undo') });
    expect(r.getSnapshot().seatUndo).toBeUndefined();
  });
});

class RaceGame extends Game<RaceGame, Seat> {
  static PlayerClass = Seat;

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<RaceGame>('place').execute((_args, ctx) => {
        ctx.player.placed += 1;
        return { success: true };
      }),
      Action.create<RaceGame>('pass').execute(() => ({ success: true })),
    );
    this.setFlow({
      root: sequence(
        simultaneousActionStep({
          name: 'race',
          actions: ['place'],
          allDone: (ctx) => ctx.game.players.some((p) => p.placed === 0) && ctx.game.players.some((p) => p.placed >= 2),
          seatUndo: true,
        }),
        actionStep({ name: 'after', actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! }),
      ),
    });
  }
}

describe('GameRunner per-seat undo and the end of the step (#1526)', () => {
  it("ends the step when the seat's restored state is what the step waits for", () => {
    const r = new GameRunner({ GameClass: RaceGame, gameType: 'race-game', gameOptions: { playerCount: 2, seed: 'race' } });
    r.start();
    for (const seat of [1, 2, 2]) expect(r.performAction('place', seat, {}).success).toBe(true);
    r.undoSeatAction(1);
    expect(r.getFlowState()?.currentPlayer).toBe(1);
    expect(r.getFlowState()?.awaitingPlayers).toBeUndefined();
  });
});

class SecretSeat extends Player<SecretGame, SecretSeat> {
  placed = 0;
  static visibleAttributes: string[] = [];
}

class SecretGame extends Game<SecretGame, SecretSeat> {
  static PlayerClass = SecretSeat;

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(Action.create<SecretGame>('place').execute((_args, ctx) => { ctx.player.placed += 1; }));
    this.setFlow({ root: simultaneousActionStep({ name: 'plan', actions: ['place'], seatUndo: true }) });
  }
}

it('keeps undo available when another seat makes the step skip a seat out of actions', () => {
  class SkippingGame extends SecretGame {
    constructor(options: GameOptions) {
      super(options);
      this.setFlow({ root: simultaneousActionStep<SecretGame>({
        actions: (_ctx, player) => player.placed === 0 ? ['place'] : [],
        skipPlayer: (_ctx, player) => player.seat === 1 && this.getPlayerOrThrow(2).placed > 0,
        playerDone: () => false,
        seatUndo: true,
      }) });
    }
  }

  const r = new GameRunner({ GameClass: SkippingGame, gameType: 'skipping-game', gameOptions: { playerCount: 3, seed: 'skip' } });
  r.start();
  for (const n of [1, 2]) expect(r.performAction('place', n, {}).success).toBe(true);

  r.undoSeatAction(1);
  expect(r.game.getPlayerOrThrow(1).placed).toBe(0);
});

class RevealGame extends Game<RevealGame, SecretSeat> {
  static PlayerClass = SecretSeat;
  revealed = false;

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<RevealGame>('place').execute((_args, ctx) => { ctx.player.placed += 1; }),
      Action.create<RevealGame>('pass').execute(() => {}),
    );
    this.setFlow({
      root: sequence(
        simultaneousActionStep({
          name: 'race',
          actions: ['place'],
          allDone: (ctx) => ctx.game.players.some((p) => p.placed === 0) && ctx.game.players.some((p) => p.placed >= 2),
          seatUndo: true,
        }),
        execute(() => { this.revealed = true; }),
        actionStep({ name: 'after', actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! }),
      ),
    });
  }
}

const undoEpochs = (r: GameRunner, seats: number[]) => seats.map((n) => {
  const { restoreEpoch, othersUndoEpoch } = buildPlayerState(r, n);
  return { seat: n, restoreEpoch, othersUndoEpoch };
});

describe("telling the other seats about a seat's undo they can see (#1998)", () => {
  it("raises othersUndoEpoch for every seat that sees the change, and the spectator, and leaves their restoreEpoch", () => {
    const r = runner();
    act(r, 1, 'place');
    r.undoSeatAction(1);
    expect(undoEpochs(r, [1, 2, 0])).toEqual([
      { seat: 1, restoreEpoch: 1, othersUndoEpoch: 0 },
      { seat: 2, restoreEpoch: 0, othersUndoEpoch: 1 },
      { seat: 0, restoreEpoch: 0, othersUndoEpoch: 1 },
    ]);
  });

  it('tells no other seat of an undo it cannot see, so a secret round stays secret', () => {
    const r = new GameRunner({ GameClass: SecretGame, gameType: 'secret-game', gameOptions: { playerCount: 2, seed: 'secret' } });
    r.start();
    expect(r.performAction('place', 1, {}).success).toBe(true);
    r.undoSeatAction(1);
    expect(undoEpochs(r, [2, 0]).map((s) => s.othersUndoEpoch)).toEqual([0, 0]);
  });

  it('does not count what the flow did after the undo ended the step', () => {
    const r = new GameRunner({ GameClass: RevealGame, gameType: 'reveal-game', gameOptions: { playerCount: 2, seed: 'reveal' } });
    r.start();
    for (const n of [1, 2, 2]) expect(r.performAction('place', n, {}).success).toBe(true);
    r.undoSeatAction(1);
    expect(r.game.revealed).toBe(true);
    expect(undoEpochs(r, [2, 0]).map((s) => s.othersUndoEpoch)).toEqual([0, 0]);
  });

  it('keeps the count across a snapshot and a later restore, so it never repeats', () => {
    let r = runner();
    const start = r.getSnapshot();
    act(r, 1, 'place');
    r.undoSeatAction(1);
    r = GameRunner.fromSnapshot(JSON.parse(JSON.stringify(r.getSnapshot())), PlanGame);
    expect(buildPlayerState(r, 2).othersUndoEpoch).toBe(1);

    const restored = restoreEarlierSnapshot(r.getSnapshot(), start, PlanGame);
    expect(buildPlayerState(restored, 2).othersUndoEpoch).toBe(1);
  });
});
