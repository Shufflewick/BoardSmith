import { describe, it, expect } from 'vitest';
import { Game, Player, Action, execute, type GameOptions } from '../engine/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { SnapshotSessionHost, type SnapshotSessionAdapters } from './snapshot-session-host.js';
import { succeeded } from './op-result.test-helper.js';
import { snapshotFlowState } from '../engine/utils/index.js';

class InstantWinGame extends Game<InstantWinGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    // Registered so the game has a legal action surface; the flow never reaches it
    this.registerAction(Action.create('noop').execute(() => ({ success: true })));
    this.setFlow({
      root: execute(() => {
        // Nothing to do -- the flow's only node completes immediately.
      }),
    });
  }

  override getWinners(): Player[] {
    return this.isFinished() ? [this.getPlayer(2)!] : [];
  }
}

const instantWinGameDef: GameDefinitionLike = {
  gameClass: InstantWinGame,
  gameType: 'instant-win',
  minPlayers: 1,
  maxPlayers: 4,
};

const instantWinOptions = { playerCount: 2, seed: 'instant-win-seed' };

describe('a flow completing inside start() publishes its winners', () => {
  it('the start op result carries the game-declared winners, not an empty draw', async () => {
    const res = succeeded(await executeOp(instantWinGameDef, instantWinOptions, null, {}, { type: 'start' }));

    expect(res.success).toBe(true);
    expect(snapshotFlowState(res.snapshot)?.complete).toBe(true);
    expect(res.snapshot.winners).toEqual([2]);
  });

  it('the host broadcasts isDraw:false with the winner seat', async () => {
    const broadcastLog: unknown[][] = [];
    const adapters: SnapshotSessionAdapters = {
      playerCount: 2,
      executeOp: (snap, pend, op) =>
        executeOp(instantWinGameDef, instantWinOptions, snap, pend, op),
      push: () => {}, record: ({ players: views }, meta) => broadcastLog.push([views, meta]),
    };

    const host = new SnapshotSessionHost(adapters);
    await host.start();

    expect(broadcastLog.length).toBeGreaterThan(0);
    const meta = broadcastLog[broadcastLog.length - 1][1];
    expect(meta).toMatchObject({ isComplete: true, winners: [2], isDraw: false });
  });
});
