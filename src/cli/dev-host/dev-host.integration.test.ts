// Order-dependent: the tests are steps against one server and host from beforeAll, so --sequence.shuffle breaks it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { WebSocketServer, WebSocket as NodeWebSocket } from 'ws';
import { Game, Player, Action, actionStep, loop, type GameOptions } from '../../engine/index.js';
import { executeOp, ErrorCode, type GameDefinitionLike } from '../../session/index.js';
import { MultiplayerHost } from './multiplayer-host.js';
import { claimDevHostSocket } from './connection-handler.js';
import { DEV_HOST_WS_PATH } from './socket-path.js';
import { createDevHostClient, type DevHostInboundMessage } from '../../client/dev-host-client.js';
import { boundaryKeyOfView } from '../../session/testing/boundary-stamp.js';

class PassGame extends Game<PassGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.registerAction(
      Action.create('twoStep')
        .chooseFrom('first', {
          choices: ['a', 'b'],
          boardRefs: () => {
            throw new Error('dev-host-integration test: boardRefs() deliberately throws');
          },
        })
        .chooseFrom('second', { choices: ['x', 'y'] })
        .execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({ actions: ['pass', 'twoStep'], player: (ctx) => ctx.game.getPlayer(1)! , turnScope: 'restart' }),
      }),
    });
  }
}

const gameDef = {
  gameClass: PassGame,
  gameType: 'pass',
  minPlayers: 1,
  maxPlayers: 2,
} satisfies GameDefinitionLike;

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor: condition never became true');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface ServedDevHost {
  readonly url: string;
  close(): Promise<void>;
}

async function serveDevHost(host: MultiplayerHost, clients: Map<string, NodeWebSocket>): Promise<ServedDevHost> {
  const claimed = claimDevHostSocket({
    mpHost: host,
    clients,
    queue: { admit: (message) => message.run() },
    onError: (err) => {
      throw err instanceof Error ? err : new Error(String(err));
    },
  });
  const server: Server = createServer();
  claimed.attach(server, () => undefined);
  // An upgraded socket is no longer the HTTP server's to close, so the test holds every raw socket to end them.
  const rawSockets = new Set<Socket>();
  server.on('connection', (raw) => {
    rawSockets.add(raw);
    raw.once('close', () => rawSockets.delete(raw));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address === 'string' || address === null) {
    throw new Error('Expected an AddressInfo from an HTTP server listening on port 0.');
  }
  return {
    url: `ws://127.0.0.1:${address.port}${DEV_HOST_WS_PATH}`,
    close: async () => {
      claimed.close();
      for (const raw of rawSockets) raw.destroy();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

describe('dev-host integration: createDevHostClient against a real in-process WS server', () => {
  let host: MultiplayerHost;
  let served: ServedDevHost;
  const sockets = new Map<string, NodeWebSocket>();

  beforeAll(async () => {
    host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 1,
      maxPlayers: gameDef.maxPlayers,
      makeSeed: () => 'dev-host-integration',
      // Two people sit at this table and use the debug ops, so debugging is forced on as `--debug` does (#481).
      debug: true,
      executeOp: (gameOptions, snapshot, pendingState, op, hostOptions) =>
        executeOp(gameDef, gameOptions, snapshot, pendingState, op, hostOptions),
      send: (clientId, message) => {
        const sock = sockets.get(clientId);
        if (sock && sock.readyState === sock.OPEN) sock.send(JSON.stringify(message));
      },
    });
    served = await serveDevHost(host, sockets);
  });

  afterAll(async () => {
    sockets.clear();
    await served.close();
  });

  it('drives connect -> hello -> getLobby -> join -> getState -> action -> debugToggle/uiSwitch', async () => {
    const { url } = served;

    const clientA = createDevHostClient(url);
    await clientA.opened;

    clientA.hello();
    await waitFor(async () => (await clientA.getLobby()).phase === 'playing');

    const lobbyAfterStart = await clientA.getLobby();
    expect(lobbyAfterStart.phase).toBe('playing');
    expect(lobbyAfterStart.playerCount).toBe(2);
    expect(lobbyAfterStart.minPlayers).toBe(1);
    expect(lobbyAfterStart.seats.find((s) => s.seat === 1)).toMatchObject({ held: true, mine: true });
    expect(lobbyAfterStart.seats.some((s) => 'clientId' in s)).toBe(false);

    const stateA = await clientA.getState();
    expect(stateA.view).toBeTruthy();
    const seatAView = stateA.view as { state: { isMyTurn: boolean } };
    expect(seatAView.state.isMyTurn).toBe(true);

    const clientB = createDevHostClient(url);
    await clientB.opened;
    clientB.hello();
    await waitFor(() => sockets.size === 2);
    clientB.join(2);
    await waitFor(async () => {
      try {
        const s = await clientB.getState();
        return s.view !== undefined;
      } catch {
        return false;
      }
    });

    const stateB = await clientB.getState();
    const seatBView = stateB.view as { state: { isMyTurn: boolean } };
    expect(seatBView.state.isMyTurn).toBe(false);
    expect(stateB.view).not.toEqual(stateA.view);

    const keyFor = async (c: typeof clientA) => boundaryKeyOfView((await c.getState()).view);
    const actionResult = await clientA.serverRequest('action', { actionName: 'pass', args: {}, boundaryKey: await keyFor(clientA) });
    expect(actionResult.success).toBe(true);

    const flowStateA = await clientA.serverRequest('debug:flow-state', {});
    expect(flowStateA.success).toBe(true);
    const flowDebugInfoA = flowStateA.flowDebugInfo as { description: string };
    expect(flowDebugInfoA).toBeTruthy();
    expect(typeof flowDebugInfoA.description).toBe('string');
    expect(flowDebugInfoA.description.length).toBeGreaterThan(0);
    expect(flowStateA.pendingAction).toBeUndefined();

    const stepResult = await clientA.serverRequest('selection_step', {
      actionName: 'twoStep',
      selectionName: 'first',
      value: 'a',
      boundaryKey: await keyFor(clientA),
    });
    expect(stepResult.success).toBe(true);
    expect(stepResult.actionComplete).toBe(false);

    const flowStateAPending = await clientA.serverRequest('debug:flow-state', {});
    const pendingActionA = flowStateAPending.pendingAction as { actionName: string } | undefined;
    expect(pendingActionA).toBeTruthy();
    expect(pendingActionA?.actionName).toBe('twoStep');

    const flowStateB = await clientB.serverRequest('debug:flow-state', {});
    expect(flowStateB.pendingAction).toBeUndefined();

    const wrongTurnResult = await clientB.serverRequest('action', { actionName: 'pass', args: {}, boundaryKey: await keyFor(clientB) });
    expect(wrongTurnResult.success).toBe(false);
    expect(wrongTurnResult.errorCode).toBe(ErrorCode.NOT_YOUR_TURN);

    const resolveChoicesResult = await clientA.serverRequest('resolve_choices', {
      actionName: 'twoStep',
      selectionName: 'first',
      args: {},
    });
    expect(resolveChoicesResult.success).toBe(true);
    expect(
      (resolveChoicesResult.warnings as Array<{ code: string }> | undefined)?.some(
        (w) => w.code === 'BOARD_REFS_ERROR',
      ),
    ).toBe(true);

    const logsResult = await clientA.serverRequest('debug:logs', {});
    expect(logsResult.success).toBe(true);
    const logEntries = logsResult.entries as Array<{ severity: string; message: string; source: string }>;
    expect(
      logEntries.some(
        (e) => e.severity === 'warning' && e.message.includes('boardRefs() deliberately throws'),
      ),
    ).toBe(true);

    const cancelResult = await clientA.serverRequest('cancel_action', {});
    expect(cancelResult.success).toBe(true);

    const bMessages: DevHostInboundMessage[] = [];
    const unsubscribe = clientB.onMessage((msg) => bMessages.push(msg));
    clientA.debugToggle();
    clientA.uiSwitch('custom-ui');
    await waitFor(() => bMessages.some((m) => m.type === 'uiSwitch'));
    expect(bMessages.some((m) => m.type === 'debugToggle')).toBe(true);
    expect(bMessages.some((m) => m.type === 'uiSwitch' && m.name === 'custom-ui')).toBe(true);
    unsubscribe();

    clientA.close();
    clientB.close();
  });

  it('rejects requestId-correlated requests with an actionable message when the socket never opens', async () => {
    const deadClient = createDevHostClient('ws://localhost:1', { requestTimeoutMs: 50 });
    await expect(deadClient.getLobby()).rejects.toThrow(/socket is not open/);
    deadClient.close();
  });

  it('refuses a request made before hello() at once, naming the fix, and sends nothing (#422)', async () => {
    const client = createDevHostClient(served.url, { requestTimeoutMs: 5000 });
    await client.opened;
    const sent: DevHostInboundMessage[] = [];
    client.onMessage((msg) => sent.push(msg));
    await expect(client.getLobby()).rejects.toThrow(/call `client\.hello\(\)` before 'getLobby'/);
    await expect(client.getState()).rejects.toThrow(/call `client\.hello\(\)` before 'getState'/);
    await expect(client.serverRequest('debug:logs', {})).rejects.toThrow(/call `client\.hello\(\)` before 'server_request'/);
    expect(() => client.join(2)).toThrow(/call `client\.hello\(\)` before 'join'/);
    expect(() => client.debugToggle()).toThrow(/call `client\.hello\(\)` before 'debugToggle'/);
    client.hello();
    const lobby = await client.getLobby();
    expect(lobby.phase).toBe('playing');
    expect(sent.filter((m) => m.type === 'error')).toEqual([]);
    client.close();
  });

  it('the real dev host drops a message sent before hello rather than holding it (#422)', async () => {
    // Frames on one socket arrive in order, so a reply to the post-hello request alone proves the first was dropped.
    const raw = new NodeWebSocket(served.url);
    const frames: Array<{ type?: string; requestId?: string }> = [];
    raw.on('message', (data) => frames.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve) => raw.once('open', resolve));
    raw.send(JSON.stringify({ type: 'getLobby', requestId: 'before-hello' }));
    raw.send(JSON.stringify({ type: 'hello', clientId: 'raw-422' }));
    raw.send(JSON.stringify({ type: 'getLobby', requestId: 'after-hello' }));
    await waitFor(() => frames.some((f) => f.requestId === 'after-hello'));
    expect(frames.find((f) => f.requestId === 'after-hello')?.type).toBe('lobby');
    expect(frames.some((f) => f.requestId === 'before-hello')).toBe(false);
    raw.close();
  });

  it('rejects a correlated getState request promptly with the host error, not a timeout (CR-01)', async () => {
    const unseatedClient = createDevHostClient(served.url, { requestTimeoutMs: 5000 });
    await unseatedClient.opened;
    unseatedClient.hello();
    await expect(unseatedClient.getState()).rejects.toThrow(/not seated in this game/);
    unseatedClient.close();
  });

  it('rejects a pending request immediately when the socket closes mid-request (CR-02)', async () => {
    const client = createDevHostClient(served.url, { requestTimeoutMs: 5000 });
    await client.opened;
    client.hello();
    const pendingRequest = client.getState();
    client.close();
    await expect(pendingRequest).rejects.toThrow(/connection to .* closed/);
  });

  describe('stale close (DEF-C transport-layer race)', () => {
    let staleServed: ServedDevHost;
    const staleClients = new Map<string, NodeWebSocket>();

    beforeAll(async () => {
      const staleHost = new MultiplayerHost({
        playerCount: 2,
        minPlayers: 1,
        maxPlayers: gameDef.maxPlayers,
        makeSeed: () => 'stale-close',
        executeOp: (gameOptions, snapshot, pendingState, op, hostOptions) =>
          executeOp(gameDef, gameOptions, snapshot, pendingState, op, hostOptions),
        send: (clientId, message) => {
          const sock = staleClients.get(clientId);
          if (sock && sock.readyState === sock.OPEN) sock.send(JSON.stringify(message));
        },
      });
      staleServed = await serveDevHost(staleHost, staleClients);
    });

    afterAll(async () => {
      staleClients.clear();
      await staleServed.close();
    });

    it('a stale close from the OLD socket must not orphan the reconnected (new) socket', async () => {
      const { url } = staleServed;

      const s1 = new NodeWebSocket(url);
      await new Promise<void>((resolve) => s1.once('open', resolve));
      s1.send(JSON.stringify({ type: 'hello', clientId: 'seat-a' }));
      await waitFor(() => staleClients.has('seat-a'));

      const sB = new NodeWebSocket(url);
      await new Promise<void>((resolve) => sB.once('open', resolve));
      const sBMessages: Array<{ type?: string }> = [];
      sB.on('message', (raw) => {
        try {
          sBMessages.push(JSON.parse(raw.toString()));
        } catch {
          // ignore
        }
      });
      sB.send(JSON.stringify({ type: 'hello', clientId: 'seat-b' }));
      await waitFor(() => staleClients.has('seat-b'));
      sB.send(JSON.stringify({ type: 'join', seat: 2 }));
      await waitFor(() => sBMessages.some((m) => m.type === 'joined'));

      const s2 = new NodeWebSocket(url);
      await new Promise<void>((resolve) => s2.once('open', resolve));
      const s2Messages: Array<{ type?: string; requestId?: string; view?: unknown }> = [];
      s2.on('message', (raw) => {
        try {
          s2Messages.push(JSON.parse(raw.toString()));
        } catch {
          // ignore
        }
      });
      s2.send(JSON.stringify({ type: 'hello', clientId: 'seat-a' }));
      // S2's hello must land before S1's stale close: the exact ordering the bug depended on.
      await waitFor(() => s2Messages.some((m) => m.type === 'init'));

      s1.close();
      await waitFor(() => s1.readyState === NodeWebSocket.CLOSED);
      await new Promise((resolve) => setTimeout(resolve, 20));

      const s2Key = boundaryKeyOfView([...s2Messages].reverse().find((m) => m.type === 'game_state')?.view);
      s2.send(JSON.stringify({ type: 'server_request', requestId: 'stale-r1', op: 'action', payload: { actionName: 'pass', args: {}, boundaryKey: s2Key } }));

      await waitFor(
        () => s2Messages.some((m) => m.type === 'server_response' && m.requestId === 'stale-r1'),
        1500,
      ).catch(() => {
        // swallow the waitFor timeout so the assertion below produces the
        // real, readable failure message instead of a generic timeout error.
      });

      expect(s2Messages.some((m) => m.type === 'server_response' && m.requestId === 'stale-r1')).toBe(true);
      expect(s2Messages.some((m) => m.type === 'game_state')).toBe(true);

      s2.close();
      sB.close();
    });
  });

  it('rejects requestId-correlated requests with a timeout when the socket is open but nothing replies', async () => {
    const silentServer = new WebSocketServer({ port: 0 });
    await new Promise<void>((resolve) => silentServer.once('listening', resolve));
    const silentAddress = silentServer.address();
    if (typeof silentAddress === 'string' || silentAddress === null) {
      throw new Error('Expected an AddressInfo from WebSocketServer({ port: 0 }).');
    }
    try {
      const silentClient = createDevHostClient(`ws://localhost:${silentAddress.port}`, {
        requestTimeoutMs: 50,
      });
      await silentClient.opened;
      silentClient.hello();
      await expect(silentClient.getLobby()).rejects.toThrow(/timed out after 50ms/);
      silentClient.close();
    } finally {
      await new Promise<void>((resolve, reject) => {
        silentServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
