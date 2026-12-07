import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dueSeats, type SeatActivityState } from '../../engine/index.js';
import { executeOp, type Op } from '../../session/index.js';
import { battleDefinition } from '../../session/testing/fixtures/battle-fixture.js';
import { MultiplayerHost, type HostOutbound } from './multiplayer-host.js';
import { createDevHostClientMemory } from './test-client-memory.js';
import { pageFrames } from './page-frames.test-helper.js';

const clients = createDevHostClientMemory();
beforeEach(() => clients.reset());

let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function makeHost(gate?: Promise<void>) {
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const ops: Op[] = [];
  const host = new MultiplayerHost({
    playerCount: 2,
    minPlayers: 2,
    maxPlayers: 2,
    makeSeed: () => 'external-result',
    executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
      ops.push(op);
      if (op.type === 'externalAdvance' && gate) await gate;
      return executeOp(battleDefinition, gameOptions, snap, pend, op, hostOptions);
    },
    send: (clientId, msg) => {
      sent.push({ clientId, msg });
      clients.remember(clientId, msg);
    },
  });
  const view = (clientId: string) =>
    pageFrames(sent, clientId).at(-1)!.view as { flowState: SeatActivityState & { external?: unknown } };
  const deploy = (clientId: string, strength: number) =>
    host.handleMessage(clientId, {
      type: 'server_request',
      requestId: `${clientId}-${strength}`,
      op: 'action',
      payload: { actionName: 'deploy', args: { strength }, boundaryKey: clients.key(clientId) },
    });
  return { host, ops, view, deploy };
}

describe('MultiplayerHost and an external-result step (#1973)', () => {
  it('computes the pending result itself, a unit at a time, and opens the next round', async () => {
    const h = makeHost();
    await h.host.handleMessage('A', { type: 'hello' });
    await h.host.handleMessage('B', { type: 'hello' });
    await h.host.handleMessage('B', { type: 'join', seat: 2 });
    await h.host.handleMessage('A', { type: 'restart' });

    await h.deploy('A', 2);
    await h.deploy('B', 3);

    await vi.waitFor(() => expect(dueSeats(h.view('A').flowState)).toEqual([1, 2]));
    expect(h.view('A').flowState.external).toBeUndefined();
    expect(h.ops.filter((op) => op.type === 'externalAdvance').length).toBeGreaterThan(1);
    expect(error).not.toHaveBeenCalled();
  });

  it('computes the battle of a new game that reaches the same pending work as the one it replaced', async () => {
    let open!: () => void;
    const h = makeHost(new Promise<void>((resolve) => (open = resolve)));
    await h.host.handleMessage('A', { type: 'hello' });
    await h.host.handleMessage('B', { type: 'hello' });
    await h.host.handleMessage('B', { type: 'join', seat: 2 });
    await h.host.handleMessage('A', { type: 'restart' });
    await h.deploy('A', 2);
    await h.deploy('B', 3);
    await vi.waitFor(() => expect(h.ops.some((op) => op.type === 'externalAdvance')).toBe(true));

    await h.host.handleMessage('A', { type: 'restart' });
    await h.deploy('A', 2);
    await h.deploy('B', 3);
    open();

    await vi.waitFor(() => expect(dueSeats(h.view('A').flowState)).toEqual([1, 2]));
    expect(h.view('A').flowState.external).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });
});
