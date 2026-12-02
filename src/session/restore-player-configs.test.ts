import { describe, it, expect, beforeEach } from 'vitest';
import { Game, actionStep, loop, Action, type GameOptions } from '../engine/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { runnerFromSnapshot } from './runner-from-snapshot.js';
import { SnapshotSessionHost, type SnapshotSessionAdapters } from './snapshot-session-host.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';
import type { PlayerConfig } from './types.js';

let capturedPlayerConfigs: PlayerConfig[] | undefined;

class RestoreTestGame extends Game {
  leaderSeat: number = -1;

  constructor(options: GameOptions & { playerConfigs?: PlayerConfig[] }) {
    super(options);
    capturedPlayerConfigs = options.playerConfigs;

    const leader = options.playerConfigs?.find((c) => c.isSheriff === true);
    if (leader) this.leaderSeat = options.playerConfigs!.indexOf(leader) + 1;

    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({ root: loop({ maxIterations: 100, do: actionStep({ actions: ['pass'], turnScope: 'restart' }) }) });
  }
}

const def = {
  gameClass: RestoreTestGame,
  gameType: 'restore-test',
  minPlayers: 3,
  maxPlayers: 3,
} satisfies GameDefinitionLike;

const playerConfigs: PlayerConfig[] = [
  { name: 'Alice', isSheriff: false },
  { name: 'Bob', isSheriff: false },
  { name: 'Charlie', isSheriff: true },
];

function adapters(): SnapshotSessionAdapters {
  const startOptions = { playerCount: 3, seed: 'restore-configs', playerNames: ['Alice', 'Bob', 'Charlie'], playerConfigs };
  return {
    playerCount: 3,
    executeOp: (snap, pend, op) => executeOp(def, op.type === 'start' ? startOptions : { playerCount: 3 }, snap, pend, op),
    record: () => {},
    push: () => {},
  };
}

function pass(host: SnapshotSessionHost) {
  return host.handleOp(1, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });
}

describe('playerConfigs survive every rebuild of the game, including a restored host', () => {
  beforeEach(() => {
    capturedPlayerConfigs = undefined;
  });

  it('a game rebuilt after start, and after a restore from JSON, is constructed with the start playerConfigs', async () => {
    const host = new SnapshotSessionHost(adapters());
    await host.start();
    expect(capturedPlayerConfigs).toEqual(playerConfigs);

    capturedPlayerConfigs = undefined;
    expect((await pass(host)).success).toBe(true);
    expect(capturedPlayerConfigs).toEqual(playerConfigs);

    const stored = JSON.parse(JSON.stringify(host.durableState()));
    const restored = SnapshotSessionHost.restore(adapters(), { ...stored, botSeats: [] });
    capturedPlayerConfigs = undefined;
    expect((await pass(restored)).success).toBe(true);
    expect(capturedPlayerConfigs).toEqual(playerConfigs);

    const game = runnerFromSnapshot(restored.snapshot!, { ...def, randomness: 'allowed' }).game as RestoreTestGame;
    expect(game.leaderSeat).toBe(3);
    expect(game.getConstructorOptions().playerConfigs).toEqual(playerConfigs);
  });
});
