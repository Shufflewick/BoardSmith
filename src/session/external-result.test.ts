import { describe, it, expect } from 'vitest';
import type { GameStateSnapshot } from '../engine/utils/index.js';
import { GameRunner } from '../runtime/runner.js';
import { ErrorCode } from '../types/protocol.js';
import { executeOp, type ExecutableOp, type ExecuteOpHostOptions, type OpResultFor, type StateEnvelope } from './stateless-ops.js';
import { parseExecutorOp } from './parse-executor-op.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import { simulateRandomGames } from '../testing/random-simulation.js';
import { createTestGame } from '../testing/test-game.js';
import { refused, succeeded } from './op-result.test-helper.js';
import { battleDefinition, battleOutcome, BattleGame, type BattleInput } from './testing/fixtures/battle-fixture.js';

const gameOptions = { playerCount: 2, seed: 'external-result' };

function run<T extends ExecutableOp['type']>(
  snapshot: GameStateSnapshot | null,
  op: Extract<ExecutableOp, { type: T }>,
  hostOptions?: ExecuteOpHostOptions,
): Promise<OpResultFor<T>> {
  return executeOp(battleDefinition, gameOptions, snapshot, null, op, hostOptions);
}

async function started(hostOptions?: ExecuteOpHostOptions): Promise<StateEnvelope> {
  return succeeded(await run(null, { type: 'start' }, hostOptions));
}

async function deploy(at: StateEnvelope, seat: number, strength: number, hostOptions?: ExecuteOpHostOptions): Promise<StateEnvelope> {
  return succeeded(await run(at.snapshot, {
    type: 'action',
    actionName: 'deploy',
    player: seat,
    args: { strength },
    boundaryKey: at.status.turnBoundary.key,
  }, hostOptions));
}

async function battleEntered(one = 3, two = 4, hostOptions?: ExecuteOpHostOptions): Promise<StateEnvelope> {
  return deploy(await deploy(await started(hostOptions), 1, one, hostOptions), 2, two, hostOptions);
}

function pending(at: StateEnvelope) {
  const work = at.status.external;
  if (!work) throw new Error('Expected external work to be pending.');
  return work;
}

async function advancedToTheEnd(at: StateEnvelope): Promise<{ at: StateEnvelope; digest: string; advances: number }> {
  const { id } = pending(at);
  for (let advances = 1; ; advances++) {
    const advanced = succeeded(await run(at.snapshot, { type: 'externalAdvance', id }));
    at = advanced;
    if (advanced.digest !== undefined) return { at, digest: advanced.digest, advances };
  }
}

function seatState(at: StateEnvelope, seat: number) {
  return (at.playerViews[seat - 1] as { state: unknown }).state;
}

describe('an external-result step (#1973)', () => {
  it('commits its input and names the pending work when the last seat deploys', async () => {
    const at = await battleEntered(3, 4);

    expect(at.status.turnBoundary.dueSeats).toEqual([]);
    expect(at.status.isComplete).toBe(false);
    const work = pending(at);
    expect(work).toMatchObject({ step: 'battle', version: 1, input: { round: 1, strengths: [3, 4] } });
    expect(work.id).toMatch(/^[0-9a-f]{64}$/);
    for (const view of [...at.playerViews, at.spectatorView]) {
      expect((view as { flowState: { external?: unknown } }).flowState.external).toEqual(work);
    }
  });

  it('is entered the same way when the host closes deployment with expireSeat', async () => {
    const one = await deploy(await started(), 1, 3);
    const expired = succeeded(await run(one.snapshot, {
      type: 'expireSeat',
      player: 2,
      idleAction: 'deploy',
      args: { strength: 1 },
      boundaryKey: one.status.turnBoundary.key,
    }));

    expect(pending(expired).input).toEqual({ round: 1, strengths: [3, 1] });
  });

  it('refuses every seat action while the work is pending', async () => {
    const at = await battleEntered();
    const action = await run(at.snapshot, {
      type: 'action',
      actionName: 'deploy',
      player: 1,
      args: { strength: 2 },
      boundaryKey: at.status.turnBoundary.key,
    });

    expect(refused(action).errorCode).toBe(ErrorCode.NOT_AWAITING_INPUT);
  });

  it('checks a report without changing the game, and refuses one the game says is invalid', async () => {
    const at = await battleEntered();
    const { id } = pending(at);

    const checked = succeeded(await run(at.snapshot, { type: 'externalCheck', id, report: { winner: 2, ticks: 3 } }));
    expect(checked.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(checked).not.toHaveProperty('snapshot');

    const invalid = refused(await run(at.snapshot, { type: 'externalApply', id, report: { winner: 7, ticks: 3 } }));
    expect(invalid).toMatchObject({ errorCode: ErrorCode.INVALID_REPORT, category: 'bundle' });
    expect(invalid.error).toContain('winner must be 0, 1 or 2');
  });

  it('gives one digest to reports that differ only in fields the step does not consume', async () => {
    const at = await battleEntered();
    const { id } = pending(at);
    const digest = async (report: unknown) =>
      succeeded(await run(at.snapshot, { type: 'externalCheck', id, report: report as {} })).digest;

    const plain = await digest({ winner: 2, ticks: 3 });
    expect(await digest({ ticks: 3, winner: 2, replayFrames: [1, 2, 3] })).toBe(plain);
    expect(await digest({ winner: 2, ticks: 4 })).not.toBe(plain);
    expect(await digest({ winner: 1, ticks: 3 })).not.toBe(plain);
  });

  it('applies an accepted result once, and refuses it again as stale', async () => {
    const at = await battleEntered(3, 4);
    const { id, input } = pending(at);
    const report = battleOutcome(input as BattleInput);

    const applied = succeeded(await run(at.snapshot, { type: 'externalApply', id, report }));
    expect(applied.digest).toBe(succeeded(await run(at.snapshot, { type: 'externalCheck', id, report })).digest);
    expect(applied.status.external).toBeUndefined();
    expect(applied.status.turnBoundary.dueSeats).toEqual([1, 2]);

    for (const op of [
      { type: 'externalApply', id, report },
      { type: 'externalCheck', id, report },
      { type: 'externalAdvance', id },
    ] as const) {
      expect(refused(await run(applied.snapshot, op)).errorCode).toBe(ErrorCode.STALE_SUBMISSION);
    }
  });

  it('refuses a late result for an earlier battle once the next battle is pending', async () => {
    const first = await battleEntered(3, 4);
    const firstWork = pending(first);
    const report = battleOutcome(firstWork.input as BattleInput);
    const applied = succeeded(await run(first.snapshot, { type: 'externalApply', id: firstWork.id, report }));
    const second = await deploy(await deploy(applied, 1, 3), 2, 4);

    expect(pending(second).input).toEqual({ round: 2, strengths: [3, 4] });
    expect(pending(second).id).not.toBe(firstWork.id);
    const late = refused(await run(second.snapshot, { type: 'externalApply', id: firstWork.id, report }));
    expect(late.errorCode).toBe(ErrorCode.STALE_SUBMISSION);
  });

  it('reaches the same game by trusted advances, resumed from each persisted snapshot, as by an accepted report', async () => {
    const at = await battleEntered(2, 3);
    const { id, input } = pending(at);
    const accepted = succeeded(await run(at.snapshot, { type: 'externalApply', id, report: battleOutcome(input as BattleInput) }));

    const trusted = await advancedToTheEnd(at);

    expect(trusted.advances).toBeGreaterThan(1);
    expect(trusted.digest).toBe(accepted.digest);
    expect(trusted.at.status).toEqual(accepted.status);
    expect(seatState(trusted.at, 1)).toEqual(seatState(accepted, 1));
    expect(seatState(trusted.at, 2)).toEqual(seatState(accepted, 2));
  });

  it('keeps the pending work and its progress when the game is restored mid-work', async () => {
    const at = await battleEntered(2, 3);
    const { id } = pending(at);
    const once = succeeded(await run(at.snapshot, { type: 'externalAdvance', id }));
    expect(once.digest).toBeUndefined();

    const restored = GameRunner.fromSnapshot(JSON.parse(JSON.stringify(once.snapshot)), BattleGame);
    expect(restored.pendingExternalWork()).toEqual(pending(once));
    const fresh = GameRunner.fromSnapshot(JSON.parse(JSON.stringify(at.snapshot)), BattleGame);
    const advancesFromStart = countAdvances(fresh, id);
    expect(countAdvances(restored, id)).toBe(advancesFromStart - 1);
  });

  it('fences undo at the battle, so no seat takes back the deployment it was computed from', async () => {
    const at = await battleEntered(3, 4);
    expect(refused(await run(at.snapshot, { type: 'undo', player: 2 })).success).toBe(false);

    const { id, input } = pending(at);
    const applied = succeeded(await run(at.snapshot, { type: 'externalApply', id, report: battleOutcome(input as BattleInput) }));
    const next = await deploy(applied, 1, 5);
    const undone = succeeded(await run(next.snapshot, { type: 'undo', player: 1 }));
    expect(undone.status).toEqual(applied.status);
    const again = refused(await run(undone.snapshot, { type: 'undo', player: 1 }));
    expect(again.success).toBe(false);
    expect(undone.status.external).toBeUndefined();
  });

  it('refuses debug rewind across the battle, naming why', async () => {
    const host = { debug: true, fullHistory: true };
    const at = await battleEntered(3, 4, host);
    const rewind = refused(await run(at.snapshot, { type: 'debugRewind', actionIndex: 1 }, host));

    expect(rewind.errorCode).toBe(ErrorCode.UNDO_NOT_ALLOWED);
    expect(rewind.error).toContain('externalResult');
  });

  it('gives a battle reached again from an earlier position with another deployment a new identity', async () => {
    const one = await deploy(await started(), 1, 3);
    const first = await deploy(one, 2, 4);
    const old = pending(first);
    const restored = succeeded(await run(first.snapshot, { type: 'restoreEarlier', snapshot: one.snapshot }));
    const redeployed = await deploy(restored, 2, 5);

    expect(pending(redeployed).id).not.toBe(old.id);
    const late = refused(await run(redeployed.snapshot, {
      type: 'externalApply',
      id: old.id,
      report: battleOutcome(old.input as BattleInput),
    }));
    expect(late.errorCode).toBe(ErrorCode.STALE_SUBMISSION);
  });

  it('replays an applied result from the history', async () => {
    const at = await battleEntered(3, 4);
    const { id, input } = pending(at);
    const applied = succeeded(await run(at.snapshot, { type: 'externalApply', id, report: battleOutcome(input as BattleInput) }));

    const replayed = GameRunner.replay(
      { GameClass: BattleGame, gameType: 'battle', gameOptions },
      applied.snapshot,
    );

    expect(replayed.game.battles).toEqual([battleOutcome(input as BattleInput)]);
    expect(replayed.getFlowState()?.position).toEqual(applied.snapshot.flowState?.position);
  });
});

function countAdvances(runner: GameRunner, id: string): number {
  for (let advances = 1; ; advances++) {
    const advanced = runner.advanceExternalWork(id);
    if (!advanced.ok) throw new Error(advanced.reason);
    if (advanced.applied) return advances;
  }
}

describe('SnapshotSessionHost and an external-result step (#1973)', () => {
  it('applies a reported result through the host, publishes it, and wakes the bots whose turn it opens', async () => {
    const session = createHeadlessSession(battleDefinition, gameOptions, [{ seat: 1, level: 'easy' }, { seat: 2, level: 'easy' }]);
    await session.start();
    await session.host.runBotTurns();
    const work = session.host.status!.external!;
    expect(session.metas.at(-1)!.turnBoundary.dueSeats).toEqual([]);

    const report = battleOutcome(work.input as BattleInput);
    expect(succeeded(await session.host.checkExternalResult(work.id, report)).digest).toMatch(/^[0-9a-f]{64}$/);
    const published = session.metas.length;
    succeeded(await session.host.applyExternalResult(work.id, report));
    await session.host.settled();

    expect(session.metas.length).toBeGreaterThan(published);
    expect((session.host.status!.external!.input as BattleInput).round).toBe(2);
    expect(refused(await session.host.applyExternalResult(work.id, report)).errorCode).toBe(ErrorCode.STALE_SUBMISSION);
  });

  it('runs the trusted computation one persisted unit at a time', async () => {
    const persisted: unknown[] = [];
    const session = createHeadlessSession(battleDefinition, gameOptions);
    await session.start();
    await session.send(1, { type: 'action', actionName: 'deploy', player: 1, args: { strength: 2 } });
    await session.send(2, { type: 'action', actionName: 'deploy', player: 2, args: { strength: 3 } });
    const { id } = session.host.status!.external!;

    let advanced = succeeded(await session.host.advanceExternalWork(id));
    for (persisted.push(session.host.durableState()); advanced.digest === undefined; persisted.push(session.host.durableState())) {
      advanced = succeeded(await session.host.advanceExternalWork(id));
    }

    expect(persisted.length).toBeGreaterThan(1);
    expect(session.host.status!.external).toBeUndefined();
    expect(session.host.status!.turnBoundary.dueSeats).toEqual([1, 2]);
  });
});

describe('a test game and the simulator with an external-result step (#1973)', () => {
  it('settles the pending work by its trusted computation', () => {
    const testGame = createTestGame(BattleGame, { playerCount: 2, seed: 'settle' });
    testGame.doAction(1, 'deploy', { strength: 3 });
    testGame.doAction(2, 'deploy', { strength: 4 });
    testGame.settleExternalWork();

    expect(testGame.game.battles).toEqual([battleOutcome({ round: 1, strengths: [3, 4] })]);
    expect(testGame.runner.pendingExternalWork()).toBeUndefined();
  });

  it('plays random games through every battle to the end', async () => {
    const results = await simulateRandomGames(BattleGame, { count: 4, playerCounts: [2], seed: 'battles' });

    expect(results.games.map((game) => game.error)).toEqual([undefined, undefined, undefined, undefined]);
    expect(results.completed).toBe(4);
  });
});

describe('parseExecutorOp and the external-result ops (#1973)', () => {
  it('accepts each op and refuses one without its report', () => {
    expect(parseExecutorOp({ type: 'externalCheck', id: 'a', report: { winner: 1 } }).ok).toBe(true);
    expect(parseExecutorOp({ type: 'externalApply', id: 'a', report: null }).ok).toBe(true);
    expect(parseExecutorOp({ type: 'externalAdvance', id: 'a' }).ok).toBe(true);

    const missing = parseExecutorOp({ type: 'externalApply', id: 'a' });
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.error).toContain('"report"');
  });
});
