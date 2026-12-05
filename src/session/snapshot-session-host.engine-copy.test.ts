import { describe, it, expect, vi } from 'vitest';
import type { GameOptions } from '../engine/index.js';
import {
  SnapshotSessionHost,
  type PublishMeta,
  type SnapshotHostState,
  type SnapshotSessionAdapters,
} from './snapshot-session-host.js';
import type { ExecutableOp, GameDefinitionLike, OpOfType, OpResultFor } from './stateless-ops.js';

// The game's bundle carries its own engine: a second copy of every module, loaded after the host's (#1947).
vi.resetModules();
const bundleEngine = await import('../engine/index.js');
const bundleOps = await import('./stateless-ops.js');

type Engine = typeof bundleEngine;

// First to two laps wins; seat 1 moves first, so it crosses first when seat 2 completes its second lap.
function raceDef(engine: Engine): GameDefinitionLike {
  class Race extends engine.Game {
    laps: Record<string, number> = {};

    constructor(options: GameOptions) {
      super(options);
      this.registerAction(
        engine.Action.create('lap')
          .chooseFrom('lane', { choices: ['inside', 'outside'] })
          .chooseFrom('pace', { choices: ['steady', 'sprint'] })
          .execute((_args, ctx) => {
            const seat = String(ctx.player.seat);
            this.laps[seat] = (this.laps[seat] ?? 0) + 1;
            if (seat === '2' && this.laps[seat] === 2) this.finish([this.getPlayer(1)!]);
          }),
      );
      this.setFlow({
        root: engine.loop({
          maxIterations: 10,
          while: (ctx) => !ctx.game.isFinished(),
          do: engine.eachPlayer({ do: engine.actionStep({ actions: ['lap'] }) }),
        }),
      });
    }
  }
  return { gameClass: Race, gameType: 'race', minPlayers: 2, maxPlayers: 2 };
}

const options = { playerCount: 2, seed: 'engine-copy' };

// Another engine version lays its snapshot out its own way, so the host must never read inside one.
interface ForeignSnapshot { foreignLayout: unknown }

function foreign(res: OpResultFor<ExecutableOp['type']>): OpResultFor<ExecutableOp['type']> {
  return res.success && 'snapshot' in res ? { ...res, snapshot: { foreignLayout: res.snapshot } as never } : res;
}

function makeAdapters(record: (meta: PublishMeta, views: unknown[]) => void, persisted: SnapshotHostState[]): SnapshotSessionAdapters {
  const definition = raceDef(bundleEngine);
  return {
    playerCount: options.playerCount,
    executeOp: async <T extends ExecutableOp['type']>(snapshot: unknown, pending: Record<string, unknown> | null, op: OpOfType<T>) => {
      const inner = snapshot === null ? null : (snapshot as ForeignSnapshot).foreignLayout;
      return foreign(await bundleOps.executeOp(definition, options, inner, pending, op)) as OpResultFor<T>;
    },
    record: ({ players }, meta) => record(meta, players),
    push: () => {},
    persist: (state) => {
      persisted.push(JSON.parse(JSON.stringify(state)) as SnapshotHostState);
    },
  };
}

function pick(host: SnapshotSessionHost, selectionName: 'lane' | 'pace', value: string) {
  return host.handleOp(1, {
    type: 'selectionStep',
    player: 1,
    actionName: 'lap',
    selectionName,
    value,
    boundaryKey: host.status!.turnBoundary.key,
  });
}

describe('SnapshotSessionHost runs a table whose bundle carries a different engine copy (#1947)', () => {
  it('plays, restores and finishes a game without reading inside its snapshot', async () => {
    const metas: PublishMeta[] = [];
    const views: unknown[][] = [];
    const persisted: SnapshotHostState[] = [];
    const record = (meta: PublishMeta, players: unknown[]) => {
      metas.push(meta);
      views.push(players);
    };
    const first = new SnapshotSessionHost(makeAdapters(record, persisted));
    first.setBotSeats([{ seat: 2 }]);
    await first.start();
    expect(metas.at(-1)!.turnBoundary.dueSeats).toEqual([1]);

    expect((await pick(first, 'lane', 'inside')).success).toBe(true);
    const seatOne = views.at(-1)![0] as { state: { pendingAction?: { actionName: string; heldPicks: string[] } } };
    expect(seatOne.state.pendingAction).toMatchObject({ actionName: 'lap', heldPicks: ['lane'] });

    const restored = SnapshotSessionHost.restore(makeAdapters(record, persisted), { ...persisted.at(-1)!, botSeats: [{ seat: 2 }] });
    expect(metas.at(-1)).toMatchObject({ cause: 'restore', isComplete: false, turnBoundary: { dueSeats: [1] } });

    expect((await pick(restored, 'pace', 'sprint')).success).toBe(true);
    await restored.runBotTurns();
    expect(metas.at(-1)!.turnBoundary.dueSeats).toEqual([1]);

    expect((await pick(restored, 'lane', 'outside')).success).toBe(true);
    expect((await pick(restored, 'pace', 'steady')).success).toBe(true);
    await restored.runBotTurns();

    expect(metas.at(-1)).toMatchObject({ isComplete: true, winners: [1], turnBoundary: { dueSeats: [] } });
    expect(restored.isComplete).toBe(true);
    expect(restored.winners).toEqual([1]);
  });
});
