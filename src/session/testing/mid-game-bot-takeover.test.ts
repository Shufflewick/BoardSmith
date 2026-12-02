import { describe, it, expect, vi } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import {
  simultaneousRoundsFixtureDefinition,
  TOTAL_ROUNDS,
} from './fixtures/simultaneous-rounds-fixture.js';
import { SnapshotSessionHost, type SnapshotSessionAdapters } from '../snapshot-session-host.js';
import type { Op, OpResult } from '../stateless-ops.js';
import { stubExecuteOp, succeeded, refused } from '../op-result.test-helper.js';

const twoSeats = { playerCount: 2, seed: 'takeover' };

type Session = ReturnType<typeof createHeadlessSession>;

const lastBoundary = (session: Session) => session.metas.at(-1)!.turnBoundary;

const commit = (session: Session, seat: number) =>
  session.send(seat, { type: 'action', actionName: 'commit', player: seat, args: {} });

async function actionHistory(session: Session): Promise<Array<{ name: string; player: number }>> {
  const res = succeeded(await session.send(1, { type: 'debugHistory' }));
  return (res.actionHistory as Array<{ name: string; player: number }>).map((a) => ({
    name: a.name,
    player: a.player,
  }));
}

describe('mid-game bot takeover (BSMITH-03)', () => {
  it('case 1 — a seat converted mid-game is played by a bot, with no further human input', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();
    expect(lastBoundary(session).dueSeats).toEqual([1, 2]);

    await commit(session, 1);
    const before = lastBoundary(session);
    expect(before.dueSeats).toEqual([2]);
    expect(await actionHistory(session)).toEqual([{ name: 'commit', player: 1 }]);

    session.makeSeatBot(2);
    const res = succeeded(await session.send(2, { type: 'convertSeatToBot', seat: 2 }));

    expect(res.success, `convertSeatToBot failed: ${res.error ?? ''}`).toBe(true);
    expect(res.convertedSeat).toBe(2);

    const after = lastBoundary(session);
    expect(after.key).not.toBe(before.key);
    expect(after.dueSeats).toEqual([1, 2]);

    expect(await actionHistory(session)).toEqual([
      { name: 'commit', player: 1 },
      { name: 'commit', player: 2 },
    ]);
  });

  it('case 2 — the conversion op ALONE drives the pump; flipping the roster without it parks the table', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();
    await commit(session, 1);
    const parked = lastBoundary(session);
    expect(parked.dueSeats).toEqual([2]);

    session.makeSeatBot(2);
    expect(lastBoundary(session)).toEqual(parked);
    expect(await actionHistory(session)).toEqual([{ name: 'commit', player: 1 }]);

    // No host.runBotTurns() here: the conversion op itself must be the wake
    await session.send(2, { type: 'convertSeatToBot', seat: 2 });

    expect(lastBoundary(session).key).not.toBe(parked.key);
    expect(await actionHistory(session)).toContainEqual({ name: 'commit', player: 2 });
  });

  it('case 3 — a converted seat and a seat that started as bot produce the SAME observable play', async () => {
    // start() does not pump, so seat 1 moves first in both
    const startedAsBot = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats, [
      { seat: 2 },
    ]);
    await startedAsBot.start();
    await commit(startedAsBot, 1);

    const converted = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await converted.start();
    await commit(converted, 1);
    converted.makeSeatBot(2);
    await converted.send(2, { type: 'convertSeatToBot', seat: 2 });

    expect(lastBoundary(converted)).toEqual(lastBoundary(startedAsBot));
    expect(await actionHistory(converted)).toEqual(await actionHistory(startedAsBot));
  });

  it('case 4 — converting a seat the roster does not report as bot is refused, loudly and actionably', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();
    await commit(session, 1);
    const before = lastBoundary(session);

    const res = refused(await session.send(2, { type: 'convertSeatToBot', seat: 2 }));

    expect(res.success).toBe(false);
    expect(res.category).toBe('protocol');
    expect(res.error).toContain('seat 2');
    expect(res.error).toMatch(/roster/i);

    expect(lastBoundary(session)).toEqual(before);
    expect(await actionHistory(session)).toEqual([{ name: 'commit', player: 1 }]);
  });

  it('case 5 — converting an already-converted seat succeeds and does not move the game again', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();
    await commit(session, 1);

    session.makeSeatBot(2);
    const first = await session.send(2, { type: 'convertSeatToBot', seat: 2 });
    expect(first.success).toBe(true);
    const settled = lastBoundary(session);
    const historyAfterFirst = await actionHistory(session);

    const second = succeeded(await session.send(2, { type: 'convertSeatToBot', seat: 2 }));
    expect(second.success).toBe(true);
    expect(second.convertedSeat).toBe(2);

    expect(lastBoundary(session)).toEqual(settled);
    expect(await actionHistory(session)).toEqual(historyAfterFirst);
  });

  it('case 5b — a re-conversion arriving DURING an in-flight pump is never swallowed', async () => {
    const base = {
      success: true,
      snapshot: { flowState: {}, winners: [], actionHistory: [] },
      playerViews: [],
    };
    let searches = 0;
    let releaseFirstSearch = () => {};
    const firstSearch = new Promise<void>((resolve) => {
      releaseFirstSearch = resolve;
    });

    const adapters: SnapshotSessionAdapters = {
      playerCount: 2,
      executeOp: stubExecuteOp(async (_snap, _pend, op) => {
        if (op.type !== 'botSuggest') return { ...base };
        searches++;
        if (searches === 1) await firstSearch;
        return { success: true };
      }),
      record: () => {}, push: () => {},
    };

    const host = new SnapshotSessionHost(adapters);
    host.setBotSeats([{ seat: 2 }]);
    await host.start();

    const firstConversion = host.handleOp(2, { type: 'convertSeatToBot', seat: 2 });
    await vi.waitFor(() => expect(searches).toBe(1));
    const secondConversion = host.handleOp(2, { type: 'convertSeatToBot', seat: 2 });
    releaseFirstSearch();
    const [first, second] = await Promise.all([firstConversion, secondConversion]);

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(searches).toBe(2);
  });

  it('case 6 — converting a seat in a finished game is refused with a clear reason, and never hangs', async () => {
    const session = createHeadlessSession(simultaneousRoundsFixtureDefinition, twoSeats);
    await session.start();
    for (let round = 0; round < TOTAL_ROUNDS; round++) {
      await commit(session, 1);
      await commit(session, 2);
    }
    expect(session.host.isComplete).toBe(true);
    const terminal = lastBoundary(session);
    expect(terminal.dueSeats).toEqual([]);

    session.makeSeatBot(2);
    const res = refused(await session.send(2, { type: 'convertSeatToBot', seat: 2 }));

    expect(res.success).toBe(false);
    expect(res.category).toBe('protocol');
    expect(res.error).toMatch(/complete/i);
    expect(lastBoundary(session)).toEqual(terminal);
  });

  it('case 7 — a conversion-started pump is still stopped at MAX_BOT_MOVES_PER_RUN', async () => {
    // A bot that always finds a move would loop forever unless the conversion reuses the bounded runBotTurns
    const base = {
      success: true,
      snapshot: { flowState: {}, winners: [], actionHistory: [] },
      playerViews: [],
    };
    let botCallCount = 0;
    const adapters: SnapshotSessionAdapters = {
      playerCount: 2,
      executeOp: stubExecuteOp(async (_snap, _pend, op) => {
        if (op.type === 'botSuggest') return { success: true, botPlayer: 2, suggestedAction: 'go', suggestedArgs: {} };
        if (op.type === 'action' && op.player === 2) {
          botCallCount++;
          return { ...base };
        }
        return { ...base };
      }),
      record: () => {}, push: () => {},
    };

    const host = new SnapshotSessionHost(adapters);
    host.setBotSeats([{ seat: 2 }]);
    await host.start();

    await expect(host.handleOp(2, { type: 'convertSeatToBot', seat: 2 })).rejects.toThrow(/20000 moves in a row/);
    expect(botCallCount).toBe(20_000);
  });
});
