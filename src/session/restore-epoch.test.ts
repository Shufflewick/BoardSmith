import { describe, it, expect } from 'vitest';
import { GameRunner } from '../runtime/index.js';
import { createHeadlessSession, type HeadlessSession } from '../testing/headless-session.js';
import { SnapshotSessionHost, type SnapshotHostState } from './snapshot-session-host.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import type { PlayerGameState } from './types.js';
import { MoveGame } from './move-game.test-helper.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';

const definition: GameDefinitionLike & { gameClass: typeof MoveGame } = {
  gameClass: MoveGame,
  gameType: 'move',
  minPlayers: 2,
  maxPlayers: 2,
};
const tableOptions = { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'b17-seed' };

async function newSession(): Promise<HeadlessSession<MoveGame>> {
  const session = createHeadlessSession(definition, tableOptions);
  await session.start();
  return session;
}

function stateOf(session: HeadlessSession<MoveGame>, seat: number): PlayerGameState {
  return seat === 0 ? (session.spectatorViews.at(-1) as { state: PlayerGameState }).state : session.playerState(seat);
}

async function move(session: HeadlessSession<MoveGame>, index: number) {
  const destination = session.readGame().rooms[index].id;
  const result = await session.send(1, { type: 'action', actionName: 'move', player: 1, args: { destination } });
  expect(result.success).toBe(true);
}

async function undo(session: HeadlessSession<MoveGame>) {
  expect((await session.send(1, { type: 'undo', player: 1 })).success).toBe(true);
}

describe('B17: restoreEpoch is broadcast on every seat', () => {
  it('starts at 0 for every seat, including spectators', async () => {
    const session = await newSession();
    for (const seat of [0, 1, 2]) {
      expect(stateOf(session, seat).restoreEpoch).toBe(0);
    }
  });

  it('bumps on undo, and again on every further restore', async () => {
    const session = await newSession();

    await move(session, 1);
    expect(session.readGame().pawnRoom()).toBe('engine');
    expect(stateOf(session, 1).restoreEpoch).toBe(0);

    await undo(session);
    expect(session.readGame().pawnRoom()).toBe('bridge');
    for (const seat of [0, 1, 2]) {
      expect(stateOf(session, seat).restoreEpoch).toBe(1);
    }

    await move(session, 2);
    expect(stateOf(session, 1).restoreEpoch).toBe(1);

    await undo(session);
    expect(stateOf(session, 1).restoreEpoch).toBe(2);
  });

  it('bumps on rewind, not just undo', async () => {
    const session = await newSession();
    await move(session, 1);
    await move(session, 2);
    expect(stateOf(session, 1).restoreEpoch).toBe(0);

    const rewind = await session.send(1, { type: 'debugRewind', actionIndex: 0 });
    expect(rewind.success).toBe(true);
    expect(stateOf(session, 1).restoreEpoch).toBe(1);
  });

  it('survives a cold restart, and a plain restore does not bump it', async () => {
    const session = await newSession();
    await move(session, 1);
    await undo(session);
    expect(stateOf(session, 1).restoreEpoch).toBe(1);

    const loaded = JSON.parse(JSON.stringify(session.host.durableState())) as SnapshotHostState;
    const published: unknown[][] = [];
    const restored = SnapshotSessionHost.restore(
      {
        playerCount: 2,
        executeOp: (snap, pend, op) => executeOp(definition, tableOptions, snap, pend, op),
        record: (views) => published.push(views.players),
        push: () => {},
      },
      { ...loaded, botSeats: [] },
    );
    const destination = session.readGame().rooms[2].id;
    const played = await restored.handleOp(1, {
      type: 'action', actionName: 'move', player: 1, args: { destination }, boundaryKey: boundaryKeyOfHost(restored),
    });
    expect(played.success).toBe(true);
    expect((published.at(-1)![0] as { state: PlayerGameState }).state.restoreEpoch).toBe(1);

    const again = GameRunner.fromSnapshot(loaded.snapshot!, MoveGame);
    expect(again.restoreEpoch).toBe(1);
  });

  it('is not moved by a read-only time-travel preview', async () => {
    const session = await newSession();
    await move(session, 1);

    const at0 = await session.send(1, { type: 'debugStateAt', actionIndex: 0, player: 1 });
    expect(at0.success).toBe(true);

    expect(stateOf(session, 1).restoreEpoch).toBe(0);
  });
});
