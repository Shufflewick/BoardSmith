import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OpSuccess } from './stateless-ops.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';
import type { SerializedFlowDebugInfo } from './types.js';
import type { HostWorkGate } from './host-work-gate.js';
import { SnapshotSessionHost, type RulesReload } from './snapshot-session-host.js';
import { stubExecuteOp } from './op-result.test-helper.js';

type Count = { count: number };

function manualGate() {
  let pending = false;
  const held: Array<() => void | Promise<void>> = [];
  const gate: HostWorkGate = {
    get reloadPending() {
      return pending;
    },
    hold(work) {
      if (pending || held.length > 0) held.push(work);
      else void work();
    },
  };
  return {
    gate,
    held,
    saved: () => {
      pending = true;
    },
    settle: async () => {
      pending = false;
      while (held.length > 0) await held.shift()!();
    },
  };
}

function countingSession(options: { botSeats?: Array<{ seat: number }>; botsStopAt?: number; onBotSearch?: () => void }) {
  const rules = { step: 1 };
  const gate = manualGate();
  const views: Count[] = [];
  const result = (snapshot: Count): OpSuccess<'start'> => ({
    success: true,
    // The host holds only a snapshot that carries its flow state and winners
    snapshot: { ...snapshot, flowState: {}, winners: [], actionHistory: [] } as unknown as GameStateSnapshot,
    playerViews: [{ state: { count: snapshot.count } }],
    spectatorView: undefined,
    flowDebugInfo: {} as SerializedFlowDebugInfo,
    persistCommit: {},
  });
  const executeOp = stubExecuteOp(async (snapshot, _pending, op) => {
    const at = snapshot as Count;
    switch (op.type) {
      case 'start':
        return result({ count: 0 });
      case 'botSuggest':
        options.onBotSearch?.();
        if (options.botsStopAt !== undefined && at.count >= options.botsStopAt) return { success: true };
        return { success: true, botPlayer: 1, suggestedAction: 'bump', suggestedArgs: {} };
      case 'action':
        return result({ count: at.count + rules.step });
      default:
        throw new Error(`this test's game does not answer ${op.type}`);
    }
  });
  const host = new SnapshotSessionHost({
    playerCount: 1,
    executeOp,
    hostWork: gate.gate,
    push: () => {}, record: ({ players: playerViews }) => {
      const view = playerViews[0] as { state: Count & { demoControls?: { canStepBack: boolean } } } | undefined;
      if (view !== undefined) views.push(view.state);
    },
  });
  host.setBotSeats(options.botSeats ?? []);
  const adopt = (step: number) =>
    host.adoptReloadedRules(async (snapshot): Promise<RulesReload> => {
      rules.step = step;
      return { kind: 'restored', result: result({ count: (snapshot as unknown as Count).count }) };
    });
  return { host, gate, views, adopt, count: () => (host.snapshot as unknown as Count).count };
}

afterEach(() => vi.useRealTimers());

const SETTLED = [
  { on: 'the edited rules once they are in place', edited: true, count: 10 },
  { on: 'the old rules when the edit does not build', edited: false, count: 1 },
];

async function demoTable() {
  vi.useFakeTimers();
  const table = countingSession({});
  await table.host.start();
  await table.host.handleOp(1, { type: 'demoStart', delay: 1_000 });
  await vi.advanceTimersByTimeAsync(0);
  const stop = async () => {
    await table.host.handleOp(1, { type: 'demoStop' });
    await vi.runAllTimersAsync();
    return vi.getTimerCount();
  };
  return { ...table, stop };
}

describe('#388: the demo move due while a rules reload is pending', () => {
  it.each(SETTLED)('waits for the reload and runs on $on', async ({ edited, count }) => {
    const table = await demoTable();

    table.gate.saved();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(table.gate.held).toHaveLength(1);
    expect(table.count()).toBe(0);

    if (edited) await table.adopt(10);
    await table.gate.settle();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(table.views.find((view) => view.count > 0)?.count).toBe(count);
    expect(await table.stop()).toBe(0);
  });

  it('forgets the moves it could step back to when the rules are replaced', async () => {
    const table = await demoTable();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(table.count()).toBe(1);
    expect(table.views.at(-1)).toMatchObject({ demoControls: { canStepBack: true } });

    await table.adopt(10);
    expect(table.views.at(-1)).toMatchObject({ demoControls: { canStepBack: false } });
    expect(await table.stop()).toBe(0);
  });

  it('stops when the game cannot be carried onto the edited rules', async () => {
    const table = await demoTable();
    expect(table.host.demoRunning).toBe(true);

    await table.host.adoptReloadedRules(async () => ({ kind: 'failed', reason: 'the flow has no such step' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(table.host.demoRunning).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(table.count()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('#388: a chain of bot moves running when a save lands', () => {
  it.each([
    { on: 'the edited rules once they are in place', edited: true, count: 11 },
    { on: 'the old rules when the edit does not build', edited: false, count: 3 },
  ])('yields to the reload between moves and goes on on $on', async ({ edited, count }) => {
    let searches = 0;
    const table = countingSession({
      botSeats: [{ seat: 1 }],
      botsStopAt: 3,
      onBotSearch: () => {
        if (++searches === 1) table.gate.saved();
      },
    });
    await table.host.start();
    await table.host.runBotTurns();

    expect(table.count()).toBe(1);
    expect(table.gate.held.length).toBeGreaterThan(0);

    if (edited) await table.adopt(10);
    await table.gate.settle();
    expect(table.count()).toBe(count);
  });
});
