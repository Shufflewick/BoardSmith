import { beforeEach, describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, loop, eachPlayer, type GameOptions } from '../../engine/index.js';
import { executeOp, type GameDefinitionLike } from '../../session/index.js';
import { MultiplayerHost, type HostOutbound } from './multiplayer-host.js';
import { manualGraceTimer } from './reconnect-grace.test-helper.js';
import { createDevHostClientMemory } from './test-client-memory.js';

const clients = createDevHostClientMemory();
const rememberRendered = clients.remember;
const clientKey = (clientId: string) => clients.key(clientId);

beforeEach(() => clients.reset());


class RaceGame extends Game<RaceGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({ maxIterations: 5, do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }) }),
    });
  }
}

const raceDef = {
  gameClass: RaceGame,
  gameType: 'race',
  minPlayers: 2,
  maxPlayers: 2,
} satisfies GameDefinitionLike;

function makeDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeRaceHost(
  gate: { promise: Promise<void> } | null,
  botGate?: { wait: Promise<void>; reached: () => void },
) {
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const graces = manualGraceTimer();
  const host = new MultiplayerHost({
    reconnectTimer: graces.timer,
    playerCount: 2,
    minPlayers: 2,
    maxPlayers: raceDef.maxPlayers,
    designatedBotSeats: botGate ? [1] : undefined,
    makeSeed: () => 'race',
    executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
      if (op.type === 'start' && gate) await gate.promise;
      if (op.type === 'botSuggest' && botGate) {
        botGate.reached();
        await botGate.wait;
      }
      return executeOp(raceDef, gameOptions, snap, pend, op, hostOptions);
    },
    send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
  });
  const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
  const lastOfType = (clientId: string, type: HostOutbound['type']) =>
    [...to(clientId)].reverse().find((m) => m.type === type) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const lastLobby = () => [...sent].reverse().find((e) => e.msg.type === 'lobby')?.msg as
    | { seats: Array<{ seat: number; held: boolean; connected: boolean }> }
    | undefined;
  const passes = async (clientId: string, requestId: string): Promise<boolean> => {
    await host.handleMessage(clientId, {
      type: 'server_request',
      requestId,
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: clientKey(clientId) },
    });
    const answer = to(clientId).find((m) => m.type === 'server_response' && m.requestId === requestId);
    return answer?.type === 'server_response' && answer.result.success === true;
  };
  return { host, sent, to, lastOfType, lastLobby, graces, passes, clear: () => (sent.length = 0) };
}

async function seatedTable() {
  const table = makeRaceHost(null);
  await table.host.handleMessage('A', { type: 'hello' });
  await table.host.handleMessage('B', { type: 'join', seat: 2, name: 'B' });
  return table;
}

function botCovers(host: MultiplayerHost, seat: number): boolean {
  return (host as any).botSeats.some((s: { seat: number }) => s.seat === seat); // eslint-disable-line @typescript-eslint/no-explicit-any
}

describe('MultiplayerHost — D15 disconnect-mid-startGame-await race (DEVHOST-03)', () => {
  it('a disconnect landing INSIDE the `await session.start()` window leaves the seat bot-covered post-fix (pre-fix: orphaned, loop stalls)', async () => {
    const gate = makeDeferred();
    const { host, lastOfType, graces } = makeRaceHost(gate);

    // hello runs synchronously down into the gated start op, so the next line lands inside the await.
    const helloPromise = host.handleMessage('A', { type: 'hello' });

    host.disconnect('A');
    await graces.elapse();

    gate.resolve();
    await helloPromise;

    const state = lastOfType('A', 'game_state');
    expect(state).toBeTruthy();
    expect((host as any).botSeats.some((s: { seat: number }) => s.seat === 1)).toBe(true); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(state.isComplete).toBe(false);
  });

  it('BUG-12: a plain disconnect AFTER a normal start is bot-covered too, once the reconnect grace runs out', async () => {
    // B is here only so the lobby broadcast after A leaves has a connected recipient.
    const { host, lastLobby, graces } = await seatedTable();

    host.disconnect('A');
    await graces.elapse();

    expect(botCovers(host, 1)).toBe(true);

    const seat1 = lastLobby()?.seats.find((s) => s.seat === 1);
    expect(seat1?.held).toBe(true);
    expect(seat1?.connected).toBe(false);
  });

  it('NEGATIVE CONTROL: the FOLLOWER disconnecting is NOT bot-covered — follow-mode persists across reloads and keeps bot paused', async () => {
    const { host, graces } = makeRaceHost(null);
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });

    // A follower covers every seat, so a bot here would steal the move the follower is coming back for.
    host.disconnect('A');
    await graces.elapse();

    expect((host as any).botSeats).toHaveLength(0); // eslint-disable-line @typescript-eslint/no-explicit-any
  });

  it('reclaim: a reconnecting human takes back the bot-covered seat — the bot yields, proven by the human successfully acting on the very NEXT round (not just static state)', async () => {
    const gate = makeDeferred();
    const { host, lastLobby, to, graces } = makeRaceHost(gate);

    const helloPromise = host.handleMessage('A', { type: 'hello' });
    host.disconnect('A');
    await graces.elapse();
    // B joins as a human so the bot pump halts after seat 1, leaving a real turn to test the reclaim on.
    host.handleMessage('B', { type: 'join', seat: 2, name: 'B' });
    gate.resolve();
    await helloPromise;

    expect((host as any).botSeats.some((s: { seat: number }) => s.seat === 1)).toBe(true); // eslint-disable-line @typescript-eslint/no-explicit-any

    const preReconnectLobby = lastLobby();
    const seat1PreReconnect = preReconnectLobby?.seats.find((s) => s.seat === 1);
    expect(seat1PreReconnect?.held).toBe(true);
    expect(seat1PreReconnect?.connected).toBe(false);

    await host.handleMessage('A', { type: 'hello' });
    expect((host as any).botSeats.some((s: { seat: number }) => s.seat === 1)).toBe(false); // eslint-disable-line @typescript-eslint/no-explicit-any
    const postReconnectLobby = lastLobby();
    const seat1PostReconnect = postReconnectLobby?.seats.find((s) => s.seat === 1);
    expect(seat1PostReconnect?.held).toBe(true);
    expect(seat1PostReconnect?.connected).toBe(true);

    await host.handleMessage('B', {
      type: 'server_request',
      requestId: 'b1',
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: clientKey('B') },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bResp = to('B').find((m) => m.type === 'server_response' && (m as any).requestId === 'b1') as any;
    expect(bResp?.result?.success).toBe(true);

    await host.handleMessage('A', {
      type: 'server_request',
      requestId: 'a2',
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: clientKey('A') },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const aResp = to('A').find((m) => m.type === 'server_response' && (m as any).requestId === 'a2') as any;
    expect(aResp?.result?.success).toBe(true);
  });

  it('WR-02: a `join` landing INSIDE the `await session.start()` window is reinitialized as part of startGame\'s own commit — no init/game_state until it, not waiting on an unrelated broadcast', async () => {
    const gate = makeDeferred();
    const { host, lastOfType } = makeRaceHost(gate);

    const helloPromise = host.handleMessage('A', { type: 'hello' });
    host.handleMessage('B', { type: 'join', seat: 2, name: 'B' });
    gate.resolve();
    await helloPromise;

    expect(lastOfType('B', 'init')).toBeTruthy();
    expect(lastOfType('B', 'game_state')).toBeTruthy();
  });

  it('BUG-12: a MID-GAME disconnect on the away player\'s OWN due turn does not stall the game — the bot plays it and the flow advances', async () => {
    const { host, graces, passes } = await seatedTable();

    host.disconnect('A');
    await graces.elapse();

    expect(botCovers(host, 1)).toBe(true);

    expect(await passes('B', 'b-mid')).toBe(true);

    await host.handleMessage('A', { type: 'hello' });
    expect(botCovers(host, 1)).toBe(false);
  });
});

describe('MultiplayerHost — a reload is a reconnect, not a vacancy (#412)', () => {
  it("keeps a reloading seat's turn for its player: no bot moves for it before the grace runs out", async () => {
    const { host, graces, passes } = await seatedTable();

    host.disconnect('A');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(graces.armed()).toHaveLength(1);
    expect(botCovers(host, 1)).toBe(false);
    expect(await passes('B', 'b-early')).toBe(false);

    await host.handleMessage('A', { type: 'hello' });
    expect(graces.armed()).toEqual([]);
    expect(await passes('A', 'a-back')).toBe(true);
    expect(botCovers(host, 1)).toBe(false);
  });

  it('counts a reloading seat as its player\'s when the bot seats are rebuilt', async () => {
    const { host, graces } = await seatedTable();
    host.disconnect('A');

    await host.handleMessage('B', { type: 'follow', enabled: true });
    await host.handleMessage('B', { type: 'follow', enabled: false });

    expect(botCovers(host, 1)).toBe(false);
    await graces.elapse();
    expect(botCovers(host, 1)).toBe(true);
  });

  it('withdraws the grace when another client takes the seat over', async () => {
    const { host, graces } = await seatedTable();
    host.disconnect('A');

    await host.handleMessage('C', { type: 'join', seat: 1, name: 'C' });

    expect(graces.armed()).toEqual([]);
    expect(botCovers(host, 1)).toBe(false);
  });
});

describe('MultiplayerHost — the opening bot run (#1384)', () => {
  it('sends the auto-seated page its init and view before the bots that open the game have moved', async () => {
    const bot = makeDeferred();
    const asked = makeDeferred();
    const { host, to } = makeRaceHost(null, { wait: bot.promise, reached: asked.resolve });

    const hello = host.handleMessage('A', { type: 'hello' });
    await asked.promise;

    const types = to('A').map((m) => m.type);
    expect(types).toContain('init');
    expect(types.lastIndexOf('game_state')).toBeGreaterThan(types.indexOf('init'));
    expect(to('A').find((m) => m.type === 'init')).toMatchObject({ seat: 2 });

    const statesBefore = types.filter((t) => t === 'game_state').length;
    bot.resolve();
    await hello;
    expect(to('A').filter((m) => m.type === 'game_state').length).toBeGreaterThan(statesBefore);
  });
});
