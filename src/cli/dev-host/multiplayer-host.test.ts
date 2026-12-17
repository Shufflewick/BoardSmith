import { beforeEach, describe, it, expect, vi, type MockInstance } from 'vitest';
import { Game, Player, Action, actionStep, loop, eachPlayer, PlayerFacingError, type GameOptions } from '../../engine/index.js';
import { executeOp, type GameDefinitionLike } from '../../session/index.js';
import { MultiplayerHost, type HostOutbound, type MultiplayerHostOptions, type ReconnectTimer } from './multiplayer-host.js';
import { manualGraceTimer } from './reconnect-grace.test-helper.js';
import { createDevHostClientMemory } from './test-client-memory.js';
import { succeeded } from '../../session/op-result.test-helper.js';

const clients = createDevHostClientMemory();
const rememberRendered = clients.remember;
const clientKey = (clientId: string) => clients.key(clientId);

beforeEach(() => clients.reset());

class PassGame extends Game<PassGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({ actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! , turnScope: 'restart' }),
      }),
    });
  }
}

const def = {
  gameClass: PassGame,
  gameType: 'pass',
  minPlayers: 1,
  maxPlayers: 4,
} satisfies GameDefinitionLike;

class AlternateGame extends Game<AlternateGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: eachPlayer({ do: actionStep({ actions: ['pass'] , turnScope: 'restart' }) }),
    });
  }
}

const altDef = {
  gameClass: AlternateGame,
  gameType: 'alternate',
  minPlayers: 2,
  maxPlayers: 2,
} satisfies GameDefinitionLike;

class BrokenSetupGame extends AlternateGame {
  constructor(options: GameOptions) {
    super(options);
    throw new TypeError('The deck is missing.');
  }
}

class RefusingSetupGame extends AlternateGame {
  constructor(options: GameOptions) {
    super(options);
    throw new PlayerFacingError('This table needs a board before it can start.');
  }
}

const SETUP_CRASHED =
  "The game could not start because of an error in the game's rules. The terminal running boardsmith dev shows " +
  'where. Fix the problem, then press "New game" or reload this page.';

function makeAltHost(
  opts: {
    debug?: boolean;
    playerCount?: number;
    failStart?: () => boolean;
    brokenSetup?: () => boolean;
    refusingSetup?: boolean;
    startLobby?: MultiplayerHostOptions['startLobby'];
  } = {},
) {
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const playerCount = opts.playerCount ?? 2;
  const host = new MultiplayerHost({
    playerCount,
    minPlayers: 2,
    maxPlayers: playerCount,
    makeSeed: () => 'alt',
    debug: opts.debug,
    startLobby: opts.startLobby,
    executeOp: (gameOptions, snap, pend, op, hostOptions) => {
      if (op.type === 'start' && opts.failStart?.()) throw new Error('The deck is missing.');
      const gameClass = op.type !== 'start' ? AlternateGame
        : opts.brokenSetup?.() ? BrokenSetupGame
        : opts.refusingSetup ? RefusingSetupGame
        : AlternateGame;
      return executeOp({ ...altDef, gameClass, maxPlayers: playerCount }, gameOptions, snap, pend, op, hostOptions);
    },
    send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
  });
  const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
  const has = (clientId: string, type: HostOutbound['type']) => to(clientId).some((m) => m.type === type);
  const lastOfType = (clientId: string, type: HostOutbound['type']) =>
    [...to(clientId)].reverse().find((m) => m.type === type) as any;
  const pass = (clientId: string, requestId: string) =>
    host.handleMessage(clientId, {
      type: 'server_request',
      requestId,
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: clientKey(clientId) },
    });
  return { host, sent, to, has, lastOfType, pass, clear: () => (sent.length = 0) };
}

function expectFollowingSeatTwo(lastOfType: ReturnType<typeof makeAltHost>['lastOfType']): void {
  expect(lastOfType('A', 'init').seat).toBe(2);
  expect((clients.view('A') as any).state.isMyTurn).toBe(true);
}

function makeHost(opts: { designatedBotSeats?: number[]; debug?: boolean; reconnectTimer?: ReconnectTimer } = {}) {
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const host = new MultiplayerHost({
    playerCount: 2,
    minPlayers: 1,
    maxPlayers: def.maxPlayers,
    makeSeed: () => 'mp',
    designatedBotSeats: opts.designatedBotSeats,
    debug: opts.debug,
    reconnectTimer: opts.reconnectTimer,
    executeOp: (gameOptions, snap, pend, op, hostOptions) => executeOp(def, gameOptions, snap, pend, op, hostOptions),
    send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
  });
  const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
  const has = (clientId: string, type: HostOutbound['type']) => to(clientId).some((m) => m.type === type);
  const lastOfType = (clientId: string, type: HostOutbound['type']) =>
    [...to(clientId)].reverse().find((m) => m.type === type) as any;
  return { host, sent, to, has, lastOfType, clear: () => (sent.length = 0) };
}

describe('MultiplayerHost (always-live)', () => {
  it('the first client auto-takes a seat and the game starts immediately', async () => {
    const { host, to, has } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    expect(has('A', 'init')).toBe(true);
    expect(has('A', 'game_state')).toBe(true);
    expect((to('A').find((m) => m.type === 'init') as any).seat).toBe(1);
  });

  it('the auto-seated dev avoids an --bot-designated seat', async () => {
    const { host, to } = makeHost({ designatedBotSeats: [1] });
    await host.handleMessage('A', { type: 'hello' });
    expect((to('A').find((m) => m.type === 'init') as any).seat).toBe(2);
  });

  it('a second client lands in the seat-picker, not auto-seated', async () => {
    const { host, has, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    expect(lastOfType('B', 'lobby').phase).toBe('playing');
    expect(has('B', 'init')).toBe(false);
  });

  it('a second client can take over an open/bot seat mid-game', async () => {
    const { host, has } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    expect(has('B', 'joined')).toBe(true);
    expect(has('B', 'init')).toBe(true);
    expect(has('B', 'game_state')).toBe(true);
  });

  it('rejects taking a seat held by a connected client', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 1 });
    expect(lastOfType('B', 'error')).toBeTruthy();
  });

  it.each([{ name: 42 }, { color: {} }])('#887: refuses a join with %o, and leaves the seat open', async (bad) => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2, ...(bad as any) });
    expect(lastOfType('B', 'error').message).toBe('Seat 2 was not taken: its name and color must be text.');
    await host.handleMessage('B', { type: 'getLobby', requestId: 'check' });
    expect(lastOfType('B', 'lobby').seats.find((s: any) => s.seat === 2)).toMatchObject({ held: false, connected: false });
  });

  it('#887: the lobby says which seats a bot plays now', async () => {
    const { host, lastOfType } = makeHost();
    const bots = () => lastOfType('A', 'lobby').seats.map((s: any) => s.bot);
    await host.handleMessage('A', { type: 'hello' });
    expect(bots()).toEqual([false, true]);
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    expect(bots()).toEqual([false, false]);
    await host.handleMessage('B', { type: 'leave' });
    expect(bots()).toEqual([false, true]);
  });

  it('#1025: a player who moves to the bot seat by join alone leaves their old seat to a bot, which plays it', async () => {
    const { host, lastOfType } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'join', seat: 2 });
    await host.settled();
    expect(lastOfType('A', 'lobby').seats.map((s: any) => s.bot)).toEqual([true, false]);
    expect((clients.view('A') as any).state.isMyTurn).toBe(true);
  });

  it('#1304: every lobby a seat-moving join sends already shows the seat left as played by the bot, and none repeats', async () => {
    const { host, to, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.settled();
    clear();
    await host.handleMessage('A', { type: 'join', seat: 2 });
    await host.settled();
    const lobbies = to('A').filter((m) => m.type === 'lobby').map((m: any) => m.seats.map((s: any) => s.bot));
    expect(lobbies).toEqual([[true, false]]);
  });

  it('#1304: a mid-game leave sends one lobby showing the bot on the seat, not the same lobby twice', async () => {
    const { host, to, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    await host.settled();
    clear();
    await host.handleMessage('B', { type: 'leave' });
    await host.settled();
    const lobbies = to('A').filter((m) => m.type === 'lobby').map((m: any) => m.seats.map((s: any) => s.bot));
    expect(lobbies).toEqual([[false, true]]);
  });

  it('#1025: a player who sends join for their own seat mid-game keeps it, and no bot takes it', async () => {
    const { host, lastOfType } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'join', seat: 1 });
    await host.settled();
    expect(lastOfType('A', 'lobby').seats.map((s: any) => s.bot)).toEqual([false, true]);
    expect((clients.view('A') as any).state.isMyTurn).toBe(true);
  });

  it("#887: the lobby is sent again when an away seat's grace runs out and a bot covers it", async () => {
    const graces = manualGraceTimer();
    const { host, lastOfType } = makeHost({ reconnectTimer: graces.timer });
    const bots = () => lastOfType('A', 'lobby').seats.map((s: any) => s.bot);
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    host.disconnect('B');
    expect(bots()).toEqual([false, false]);
    await graces.elapse();
    expect(bots()).toEqual([false, true]);
  });

  it('#887: the lobby is sent again when the bots stop for a follower, and when they resume', async () => {
    const { host, lastOfType } = makeHost({ debug: true });
    const bots = () => lastOfType('A', 'lobby').seats.map((s: any) => s.bot);
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    expect(bots()).toEqual([false, false]);
    await host.handleMessage('A', { type: 'follow', enabled: false });
    expect(bots()).toEqual([false, true]);
  });

  it('routes an in-game action to the session and responds to the actor', async () => {
    const { host, to, has, clear } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    clear();
    await host.handleMessage('A', {
      type: 'server_request',
      requestId: 'r1',
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: clientKey('A') },
    });
    expect(has('A', 'game_state')).toBe(true);
    const resp = to('A').find((m) => m.type === 'server_response') as any;
    expect(resp.requestId).toBe('r1');
    expect(resp.result.success).toBe(true);
  });

  it('#878: two pages that send the same request id each get their own answer', async () => {
    const { host, to, pass } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    // Every page numbers its requests from req-0, and the host runs them concurrently.
    await Promise.all([pass('A', 'req-3'), pass('B', 'req-3')]);
    const answers = (clientId: string) =>
      to(clientId).filter((m) => m.type === 'server_response').map((m) => (m as any).result.success);
    expect(answers('A')).toEqual([true]);
    expect(answers('B')).toEqual([false]);
  });

  it('#878: a request the host cannot run is answered with an error and leaves nothing in flight', async () => {
    const { host, to } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'server_request', requestId: 'r9', op: 'action', payload: undefined as any });
    const answer = to('A').find((m) => m.type === 'server_response') as any;
    expect(answer).toMatchObject({ requestId: 'r9', result: { success: false } });
    expect(answer.result.error).toMatch(/could not run.*action/i);
    expect((host as any).requestOrigin.size).toBe(0);
  });

  it('re-inits a seat on reconnect (same clientId) mid-game', async () => {
    const { host, has, clear } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    host.disconnect('A');
    clear();
    await host.handleMessage('A', { type: 'hello' });
    expect(has('A', 'init')).toBe(true);
    expect(has('A', 'game_state')).toBe(true);
  });

  it('restart rebuilds the game and re-sends init to the seated client', async () => {
    const { host, has, clear } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    clear();
    await host.handleMessage('A', { type: 'restart' });
    expect(has('A', 'init')).toBe(true);
    expect(has('A', 'game_state')).toBe(true);
  });

  it('F-12: two near-simultaneous restarts start only ONE new session (in-flight guard)', async () => {
    let startOps = 0;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 1,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'mp',
      executeOp: (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start') startOps++;
        return executeOp(def, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });

    await host.handleMessage('A', { type: 'hello' });
    startOps = 0;

    // Not awaited: the second restart must hit the concurrency guard while the first runs.
    const p1 = host.handleMessage('A', { type: 'restart' });
    const p2 = host.handleMessage('A', { type: 'restart' });
    await Promise.all([p1, p2]);

    expect(startOps).toBe(1);
  });

  it('leaving a seat mid-game frees it (reverts to open/bot)', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    await host.handleMessage('B', { type: 'leave' });
    const seat2 = lastOfType('A', 'lobby').seats.find((s: any) => s.seat === 2);
    expect(seat2.held).toBe(false);
  });
});

describe('MultiplayerHost — player configs', () => {
  it('passes playerConfigs with per-seat isBot to the game (production parity, drives in-flow bot)', async () => {
    // Games read playerConfigs[seat-1].isBot; without it a bot seat is played as human and MCTS finds no moves.
    let startOptions: any = null;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'mp',
      botLevel: 'hard',
      executeOp: (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start') startOptions = gameOptions;
        return executeOp(altDef, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });

    await host.handleMessage('A', { type: 'hello' });

    const configs = startOptions?.playerConfigs as Array<{ isBot: boolean; botLevel?: string }> | undefined;
    expect(configs).toBeDefined();
    expect(configs?.[0].isBot).toBe(false);
    expect(configs?.[1].isBot).toBe(true);
    expect(configs?.[1].botLevel).toBe('hard');
  });

  it('#1597: a game dealt while someone follows the active seat makes every seat human, since the follower plays them all', async () => {
    let startOptions: any = null;
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'mp',
      executeOp: (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start') startOptions = gameOptions;
        return executeOp(altDef, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => rememberRendered(clientId, msg),
    });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });

    await host.handleMessage('A', { type: 'restart' });

    expect(startOptions.playerIsBot).toEqual([false, false]);
    expect(startOptions.playerConfigs.map((config: { isBot: boolean }) => config.isBot)).toEqual([false, false]);
  });
});

describe('MultiplayerHost — seat stability on reconnect', () => {
  it('a seated client reconnecting after a failed start keeps its seat (not reassigned to the bot)', async () => {
    let failNextStart = true;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'mp',
      executeOp: (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start' && failNextStart) {
          failNextStart = false;
          throw new Error('simulated transient start failure');
        }
        return executeOp(altDef, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });

    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'hello' });

    const lastLobby = [...sent]
      .reverse()
      .find((e) => e.clientId === 'A' && e.msg.type === 'lobby')?.msg as
      | { seats: Array<{ seat: number; held: boolean; mine: boolean }> }
      | undefined;
    const seat1 = lastLobby?.seats.find((s) => s.seat === 1);
    const seat2 = lastLobby?.seats.find((s) => s.seat === 2);
    expect(seat1?.mine).toBe(true);
    expect(seat2?.held).toBe(false);
  });
});

describe('MultiplayerHost — configure while a game is starting (#886)', () => {
  it('is refused and changes nothing, so the lobby never shows seats the game does not have', async () => {
    let release: (() => void) | null = null;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 1,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'mp',
      executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start' && release === null && sent.length > 0) {
          await new Promise<void>((resolve) => { release = resolve; });
        }
        return executeOp(def, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });
    const lastOfType = (clientId: string, type: HostOutbound['type']) =>
      [...sent].reverse().find((e) => e.clientId === clientId && e.msg.type === type)?.msg as any;
    await host.handleMessage('A', { type: 'hello' });
    const restarting = host.handleMessage('A', { type: 'restart' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { playerCount: 4 } });
    const told = lastOfType('A', 'error');
    release!();
    await restarting;
    await host.handleMessage('A', { type: 'getLobby' });
    expect(lastOfType('A', 'lobby').seats).toHaveLength(2);
    expect(lastOfType('A', 'lobby').playerCount).toBe(2);
    expect(told?.message).toMatch(/game is starting.*try again/i);
  });
});

describe('MultiplayerHost — a restart that fails (#880)', () => {
  it('leaves no dead game behind: moves are refused, every page is told why, and a reload starts a game', async () => {
    let failStart = false;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'mp',
      executeOp: (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start' && failStart) throw new TypeError("Cannot read properties of undefined (reading 'cards')");
        return executeOp(altDef, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });
    const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
    const lastOfType = (clientId: string, type: HostOutbound['type']) =>
      [...to(clientId)].reverse().find((m) => m.type === type) as any;
    await host.handleMessage('A', { type: 'hello' });
    failStart = true;
    await host.handleMessage('A', { type: 'restart' });
    const told = lastOfType('A', 'error');
    sent.length = 0;
    await host.handleMessage('A', {
      type: 'server_request',
      requestId: 'r1',
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: clientKey('A') },
    });
    expect(to('A').some((m) => m.type === 'server_response')).toBe(false);
    expect(lastOfType('A', 'error')).toMatchObject({ message: expect.stringMatching(/no game is running.*reload/i), requestId: 'r1' });
    expect(told.message).toBe(
      "The game could not start (Cannot read properties of undefined (reading 'cards')). " +
        'Fix the problem, then press "New game" or reload this page.',
    );

    failStart = false;
    await host.handleMessage('A', { type: 'hello' });
    expect(lastOfType('A', 'init').seat).toBe(1);
  });
});

describe('MultiplayerHost — New game after a failed start (#1039)', () => {
  let printed: MockInstance<typeof console.error>;
  beforeEach(() => {
    printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => printed.mockRestore();
  });

  it('starts a game when the first start failed', async () => {
    let failStart = true;
    const { host, lastOfType } = makeAltHost({ brokenSetup: () => failStart });
    await host.handleMessage('A', { type: 'hello' });
    failStart = false;
    await host.handleMessage('A', { type: 'restart' });
    expect(lastOfType('A', 'init').seat).toBe(1);
    expect(lastOfType('A', 'error').message).toBe(SETUP_CRASHED);
  });

  it('starts a game when a restart failed', async () => {
    let failStart = false;
    const { host, lastOfType, clear } = makeAltHost({ failStart: () => failStart });
    await host.handleMessage('A', { type: 'hello' });
    failStart = true;
    await host.handleMessage('A', { type: 'restart' });
    failStart = false;
    clear();
    await host.handleMessage('A', { type: 'restart' });
    expect(lastOfType('A', 'error')).toBeUndefined();
    expect(lastOfType('A', 'init').seat).toBe(1);
  });

  it('keeps the same seats when New game fails after a check-in lobby started', async () => {
    let fail = false;
    const { host, lastOfType, clear } = makeAltHost({
      failStart: () => fail,
      startLobby: { min: 2, max: 2, bots: [] },
    });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('A', { type: 'start' });
    fail = true;
    await host.handleMessage('A', { type: 'restart' });
    expect(lastOfType('A', 'error')).toBeDefined();
    clear();
    fail = false;
    await host.handleMessage('A', { type: 'restart' });
    expect(lastOfType('A', 'init')).toMatchObject({ seat: 1 });
    expect(lastOfType('B', 'init')).toMatchObject({ seat: 2 });
    expect(lastOfType('A', 'lobby')).toMatchObject({ stage: 'seats' });
  });

  it('offers the seat picker, not check-in, after New game fails in a check-in lobby game (#1978)', async () => {
    let fail = false;
    const { host, lastOfType } = makeAltHost({ failStart: () => fail, startLobby: { min: 2, max: 2, bots: [] } });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('A', { type: 'start' });
    fail = true;
    await host.handleMessage('A', { type: 'restart' });
    await host.handleMessage('B', { type: 'getLobby', requestId: 'r1' });
    expect(lastOfType('B', 'lobby')).toMatchObject({ stage: 'seats', phase: 'lobby', requestId: 'r1' });
  });


  it('refuses New game from a page with no seat after a failed start', async () => {
    let failStart = true;
    const { host, lastOfType } = makeAltHost({ brokenSetup: () => failStart });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('C', { type: 'hello' });
    failStart = false;
    await host.handleMessage('C', { type: 'restart' });
    expect(lastOfType('C', 'error').message).toBe('No game in progress to restart.');
    expect(lastOfType('C', 'init')).toBeUndefined();
  });

  it("prints a crash in the game's setup in the terminal with its stack, and tells the page only that it crashed (#1103)", async () => {
    const { host, to } = makeAltHost({ brokenSetup: () => true });
    await host.handleMessage('A', { type: 'hello' });
    const crash = printed.mock.calls.flat().find((arg): arg is Error => arg instanceof Error);
    expect(crash?.stack).toMatch(/^TypeError: The deck is missing\.\n\s+at new BrokenSetupGame /);
    expect(printed.mock.calls.at(-1)).toEqual([`[boardsmith dev] ${SETUP_CRASHED}`]);
    expect(to('A').filter((m) => m.type === 'error')).toEqual([{ type: 'error', message: SETUP_CRASHED }]);
  });

  it("prints and shows a PlayerFacingError from the game's setup in its own words, without a stack (#1103)", async () => {
    const { host, lastOfType } = makeAltHost({ refusingSetup: true });
    await host.handleMessage('A', { type: 'hello' });
    const message =
      'The game could not start (This table needs a board before it can start.). ' +
      'Fix the problem, then press "New game" or reload this page.';
    expect(printed.mock.calls).toEqual([[`[boardsmith dev] ${message}`]]);
    expect(lastOfType('A', 'error').message).toBe(message);
  });

  it('prints a throw from the host itself in the terminal with its stack', async () => {
    const { host } = makeAltHost({ failStart: () => true });
    await host.handleMessage('A', { type: 'hello' });
    expect(printed).toHaveBeenCalledTimes(1);
    expect(printed.mock.calls[0]).toEqual([
      '[boardsmith dev] The game could not start (The deck is missing.). Fix the problem, then press "New game" or reload this page.',
      expect.stringMatching(/^Error: The deck is missing\.\n\s+at /),
    ]);
  });
});

describe('MultiplayerHost — messages during check-in (#1978)', () => {
  const CHECKING_IN = 'The game has not started yet. Wait for the host to press Start.';

  it.each([
    { type: 'getLobby', requestId: 'r1' },
    { type: 'join', seat: 1 },
    { type: 'configure', gameOptions: {} },
    { type: 'restart' },
  ] as const)('refuses $type with a readable error that keeps its request id', async (msg) => {
    const { host, lastOfType } = makeAltHost({ startLobby: { min: 2, max: 2, bots: [] } });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', msg);
    expect(lastOfType('A', 'error')).toEqual({
      type: 'error',
      message: CHECKING_IN,
      requestId: 'requestId' in msg ? msg.requestId : null,
    });
  });

  it('sends check-in as the lobby frame', async () => {
    const { host, lastOfType } = makeAltHost({ startLobby: { min: 2, max: 2, bots: [] } });
    await host.handleMessage('A', { type: 'hello' });
    expect(lastOfType('A', 'lobby')).toEqual({
      type: 'lobby',
      stage: 'check-in',
      players: [{ name: 'Player 1', mine: true }],
      bots: [],
      host: true,
      missing: 1,
      starting: false,
    });
  });
});

describe('MultiplayerHost — a move while a restart is starting (#1042)', () => {
  it('is refused with the reason, not answered success with no new state', async () => {
    let release: (() => void) | null = null;
    let starts = 0;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'mp',
      executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start' && ++starts === 2) {
          await new Promise<void>((resolve) => { release = resolve; });
        }
        return executeOp(altDef, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });
    const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
    await host.handleMessage('A', { type: 'hello' });
    const key = clientKey('A');
    const restarting = host.handleMessage('A', { type: 'restart' });
    sent.length = 0;
    await host.handleMessage('A', {
      type: 'server_request',
      requestId: 'r1',
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: key },
    });
    await host.handleMessage('A', { type: 'getState', requestId: 'r2' });
    await host.handleMessage('A', { type: 'restart' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    host.disconnect('A');
    await host.handleMessage('A', { type: 'hello' });
    const during = to('A');
    sent.length = 0;
    release!();
    await restarting;
    expect(during.some((m) => m.type === 'server_response' || m.type === 'game_state')).toBe(false);
    expect(during.some((m) => m.type === 'init')).toBe(true);
    const after = to('A').filter((m) => m.type === 'init' || m.type === 'game_state').map((m) => m.type);
    expect(after.slice(-2)).toEqual(['init', 'game_state']);
    const errors = during.filter((m) => m.type === 'error');
    expect(errors).toEqual([
      { type: 'error', message: expect.stringMatching(/game is starting.*try again/i), requestId: 'r1' },
      { type: 'error', message: expect.stringMatching(/game is starting.*try again/i), requestId: 'r2' },
      { type: 'error', message: expect.stringMatching(/game is starting.*try again/i) },
      { type: 'error', message: expect.stringMatching(/game is starting.*try again/i) },
    ]);
  });
});

describe('MultiplayerHost — stale disconnect after reconnect (DEF-C session-layer canary)', () => {
  it('drops broadcasts to a seat when a STALE disconnect() arrives after its reconnect hello (documents the consequence the dev.ts transport-layer guard must prevent)', async () => {
    // Canary: a stale disconnect after a reconnect silences the seat, which is why dev.ts checks the socket.
    const { host, to, pass, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    clear();

    await host.handleMessage('A', { type: 'hello' });
    clear();

    host.disconnect('A');

    clear();
    await pass('A', 'r1');
    expect(to('A').some((m) => m.type === 'game_state')).toBe(false);
    expect(to('A').some((m) => m.type === 'server_response')).toBe(false);
  });
});

describe('MultiplayerHost — follow active seat', () => {
  it('baseline: without follow, bot plays the open seat and the game completes', async () => {
    const { host, lastOfType, pass } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await pass('A', 'r1');
    await host.settled();
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);
  });

  it('enabling follow pauses bot and lets one client drive both seats', async () => {
    const { host, lastOfType, pass, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    clear();

    await host.handleMessage('A', { type: 'follow', enabled: true });
    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: true, seat: 1 });

    clear();
    await pass('A', 'r1');
    expect(lastOfType('A', 'init').seat).toBe(2);
    expect(lastOfType('A', 'game_state').isComplete).toBe(false);

    clear();
    await pass('A', 'r2');
    await host.settled();
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);
  });

  it('routes a follower\'s server_response back to the follower, not the empty acting seat', async () => {
    const { host, to, pass } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await pass('A', 'r1');

    await pass('A', 'r2');
    const resp = to('A').find(
      (m) => m.type === 'server_response' && (m as { requestId?: string }).requestId === 'r2',
    );
    expect(resp).toBeDefined();
  });

  it('disabling follow mid-game resumes bot for the open seat', async () => {
    const { host, lastOfType, pass, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await pass('A', 'r1');
    clear();

    await host.handleMessage('A', { type: 'follow', enabled: false });
    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: false });
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);
  });

  it('rejects enabling follow when the client holds no seat', async () => {
    const { host, lastOfType } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'follow', enabled: true });
    expect(lastOfType('B', 'error').message).toMatch(/take a seat/i);
  });

  it('follow-mode survives a follower reconnect (page reload)', async () => {
    const { host, lastOfType, pass, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await pass('A', 'r1');
    host.disconnect('A');
    clear();
    await host.handleMessage('A', { type: 'hello' });
    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: true, seat: 2 });
    expectFollowingSeatTwo(lastOfType);
  });

  it('explicitly leaving ends follow-mode', async () => {
    const { host, lastOfType } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await host.handleMessage('A', { type: 'leave' });
    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: false });
  });

  it.each([
    ['a restart', { type: 'restart' }],
    ['a configure restart', { type: 'configure', gameOptions: {} }],
  ] as const)('#460: follow-mode survives %s: no bot acts in the new game, and the follower is shown the seat that is due', async (_, message) => {
    const { host, lastOfType, pass, has, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    clear();
    await host.handleMessage('A', message);

    expect(has('A', 'follow')).toBe(false);
    await pass('A', 'r1');
    expect(lastOfType('A', 'game_state').isComplete).toBe(false);
    expectFollowingSeatTwo(lastOfType);
  });

  it('#460: a configure that removes the follower\'s seat ends follow-mode, so the bots drive the seats left', async () => {
    const { host, lastOfType } = makeHost({ designatedBotSeats: [1] });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });

    await host.handleMessage('A', { type: 'configure', gameOptions: { playerCount: 1 } });

    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: false });
  });

  it('#1597: when follow ends in a game it dealt every seat human, a bot still drives the open seat', async () => {
    const { host, lastOfType, pass } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await host.handleMessage('A', { type: 'restart' });
    await host.handleMessage('A', { type: 'follow', enabled: false });

    await pass('A', 'r1');
    await host.settled();
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);
  });

  it('#877: follow is refused while another person holds a seat, so nobody sees or plays their seat', async () => {
    const { host, lastOfType, has, pass, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    clear();
    await host.handleMessage('A', { type: 'follow', enabled: true });
    expect(lastOfType('A', 'error').message).toMatch(/only person at the table/i);
    expect(has('A', 'follow')).toBe(false);
    await pass('A', 'r1');
    expect(has('A', 'init')).toBe(false);
  });

  it('#884: under --debug, a seat its player leaves while someone follows is not handed to a bot', async () => {
    const { host, lastOfType, pass } = makeAltHost({ debug: true });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await pass('A', 'r1');
    await host.handleMessage('B', { type: 'leave' });
    await host.settled();
    expect(lastOfType('A', 'game_state').isComplete).toBe(false);
    expectFollowingSeatTwo(lastOfType);
  });

  it('#1025: under --debug, a seat its player leaves by join alone while someone follows is not handed to a bot', async () => {
    const { host, lastOfType, pass } = makeAltHost({ debug: true, playerCount: 3 });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await pass('A', 'r1');
    await host.handleMessage('B', { type: 'join', seat: 3 });
    await host.settled();
    expect(lastOfType('A', 'lobby').seats.map((s: any) => s.bot)).toEqual([false, false, false]);
    expectFollowingSeatTwo(lastOfType);
  });

  it('#877: when a second person ends follow, the bots resume the seats the follower was covering', async () => {
    const { host, lastOfType, pass } = makeAltHost({ playerCount: 3 });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await pass('A', 'r1');
    await pass('A', 'r2');
    expect(lastOfType('A', 'game_state').isComplete).toBe(false);
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    await host.settled();
    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: false });
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);
  });

  it('#877: a second person arriving at a table whose start failed ends follow before the next start', async () => {
    let failStart = false;
    const { host, lastOfType } = makeAltHost({ failStart: () => failStart });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    failStart = true;
    await host.handleMessage('A', { type: 'restart' });
    failStart = false;
    await host.handleMessage('B', { type: 'hello' });
    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: false });
    expect(lastOfType('A', 'error').message).toMatch(/follow active seat ended/i);
    expect(lastOfType('A', 'init').seat).toBe(1);
    expect(lastOfType('B', 'init').seat).toBe(2);
  });

  it('#877: a second person sitting down ends follow-mode and tells the follower why', async () => {
    const { host, lastOfType, has, pass, clear } = makeAltHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    await host.handleMessage('B', { type: 'hello' });
    clear();
    await host.handleMessage('B', { type: 'join', seat: 2 });
    expect(lastOfType('A', 'follow')).toMatchObject({ enabled: false, seat: 1 });
    expect(lastOfType('A', 'error').message).toMatch(/follow active seat ended.*someone else holds a seat/i);
    clear();
    await pass('A', 'r1');
    expect(has('A', 'init')).toBe(false);
  });
});

function makeLockedHost() {
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const host = new MultiplayerHost({
    playerCount: 2,
    minPlayers: 1,
    maxPlayers: def.maxPlayers,
    makeSeed: () => 'locked',
    teachingDisabled: true,
    executeOp: (gameOptions, snap, pend, op, hostOptions) => executeOp(def, gameOptions, snap, pend, op, hostOptions),
    send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
  });
  const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
  const lastOfType = (clientId: string, type: HostOutbound['type']) =>
    [...to(clientId)].reverse().find((m) => m.type === type) as any;
  const serverReq = (clientId: string, requestId: string, op: string, payload: Record<string, unknown> = {}) =>
    host.handleMessage(clientId, { type: 'server_request', requestId, op, payload });
  return { host, sent, to, lastOfType, serverReq, clear: () => (sent.length = 0) };
}

describe('MultiplayerHost — teaching lockout (cross-layer: teachingDisabled:true)', () => {
  it('hint op is rejected fail-loud through the real executeOp guard', async () => {
    const { host, lastOfType, serverReq } = makeLockedHost();
    await host.handleMessage('A', { type: 'hello' });

    await serverReq('A', 'r-hint', 'hint', { seat: 1 });
    const resp = lastOfType('A', 'server_response');
    expect(resp.requestId).toBe('r-hint');
    expect(resp.result.success).toBe(false);
    expect(resp.result.error).toMatch(/disabled/i);
  });

  it('heatmap-toggle op is rejected fail-loud through the real executeOp guard', async () => {
    const { host, lastOfType, serverReq } = makeLockedHost();
    await host.handleMessage('A', { type: 'hello' });

    await serverReq('A', 'r-heatmap', 'heatmap-toggle', { visible: true });
    const resp = lastOfType('A', 'server_response');
    expect(resp.requestId).toBe('r-heatmap');
    expect(resp.result.success).toBe(false);
    expect(resp.result.error).toMatch(/disabled/i);
  });

  it('demo-start op is rejected fail-loud through the real SnapshotSessionHost.handleOp guard', async () => {
    const { host, lastOfType, serverReq } = makeLockedHost();
    await host.handleMessage('A', { type: 'hello' });

    await serverReq('A', 'r-demo', 'demo-start');
    const resp = lastOfType('A', 'server_response');
    expect(resp.requestId).toBe('r-demo');
    expect(resp.result.success).toBe(false);
    expect(resp.result.error).toMatch(/disabled/i);
  });

  it('without teachingDisabled, a pass action routes normally (default unchanged)', async () => {
    const { host, lastOfType, clear } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    clear();
    await host.handleMessage('A', {
      type: 'server_request',
      requestId: 'r-pass',
      op: 'action',
      payload: { actionName: 'pass', args: {}, boundaryKey: clientKey('A') },
    });
    const resp = lastOfType('A', 'server_response');
    expect(resp.result.success).toBe(true);
  });
});

describe('MultiplayerHost — getState', () => {
  it('returns the caller\'s own seat view, matching viewForSeat, with requestId echoed', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'getState', requestId: 'gs-1' });
    const gs = lastOfType('A', 'game_state');
    expect(gs.requestId).toBe('gs-1');
    expect(gs.view).toBeDefined();
    expect(gs.isComplete).toBe(false);
  });

  it('errors (not a view) when called before any join, in lobby phase', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('Z', { type: 'getState', requestId: 'gs-2' });
    const err = lastOfType('Z', 'error');
    expect(err).toBeTruthy();
    expect(lastOfType('Z', 'game_state')).toBeUndefined();
  });

  it('errors (not a view) for a connected-but-unseated client mid-game', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'getState', requestId: 'gs-3' });
    const err = lastOfType('B', 'error');
    expect(err).toBeTruthy();
    expect(lastOfType('B', 'game_state')).toBeUndefined();
  });

  it('ignores any client-supplied seat field — seat is server-resolved only', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('B', { type: 'join', seat: 2 });
    await host.handleMessage('B', { type: 'getState', requestId: 'gs-4' });
    const gsB = lastOfType('B', 'game_state');
    expect(gsB.requestId).toBe('gs-4');
    expect(gsB.view).toBeDefined();
  });
});

describe('MultiplayerHost — getLobby', () => {
  it('returns the lobby payload in lobby phase, before any join, with requestId echoed', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('Z', { type: 'getLobby', requestId: 'gl-1' });
    const lobby = lastOfType('Z', 'lobby');
    expect(lobby).toBeTruthy();
    expect(lobby.requestId).toBe('gl-1');
    expect(lobby.phase).toBe('lobby');
  });

  it('also works mid-game (any phase)', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'getLobby', requestId: 'gl-2' });
    const lobby = lastOfType('A', 'lobby');
    expect(lobby.requestId).toBe('gl-2');
    expect(lobby.phase).toBe('playing');
  });
});

describe('MultiplayerHost — debugToggle/uiSwitch relay', () => {
  it('debugToggle fans out to ALL connected clients', async () => {
    const { host, has } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });

    await host.handleMessage('A', { type: 'debugToggle' });
    expect(has('A', 'debugToggle')).toBe(true);
    expect(has('B', 'debugToggle')).toBe(true);
  });

  it('uiSwitch forwards the name intact to all connected clients', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });

    await host.handleMessage('B', { type: 'uiSwitch', name: 'custom' });
    expect(lastOfType('A', 'uiSwitch')).toMatchObject({ name: 'custom' });
    expect(lastOfType('B', 'uiSwitch')).toMatchObject({ name: 'custom' });
  });

  it('neither op mutates game state (session untouched)', async () => {
    const { host, lastOfType, clear } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    clear();
    await host.handleMessage('A', { type: 'debugToggle' });
    await host.handleMessage('A', { type: 'uiSwitch', name: 'auto' });
    expect(lastOfType('A', 'game_state')).toBeUndefined();
    expect(lastOfType('A', 'error')).toBeUndefined();
  });
});

describe('MultiplayerHost — restart from a finished game (D11 characterization + adversarial)', () => {
  function makeAltHostWithSeedCapture(options: Pick<MultiplayerHostOptions, 'seedSnapshot'> = {}) {
    const seeds: string[] = [];
    const counts: number[] = [];
    let seedCounter = 0;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      ...options,
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: def.maxPlayers,
      makeSeed: () => `seed-${seedCounter++}`,
      executeOp: (gameOptions, snap, pend, op, hostOptions) => {
        if (op.type === 'start') {
          seeds.push((gameOptions as { seed?: string }).seed ?? '');
          counts.push(gameOptions.playerCount);
        }
        return executeOp({ ...altDef, maxPlayers: def.maxPlayers }, gameOptions, snap, pend, op, hostOptions);
      },
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });
    const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
    const lastOfType = (clientId: string, type: HostOutbound['type']) =>
      [...to(clientId)].reverse().find((m) => m.type === type) as any;
    const pass = (clientId: string, requestId: string) =>
      host.handleMessage(clientId, {
        type: 'server_request',
        requestId,
        op: 'action',
        payload: { actionName: 'pass', args: {}, boundaryKey: clientKey(clientId) },
      });
    return { host, sent, to, lastOfType, pass, seeds, counts, clear: () => (sent.length = 0) };
  }

  it("CHARACTERIZATION (already passes pre-fix): a {type:'restart'} sent to a FINISHED game restarts with a fresh runner+seed (the guard never rejected this)", async () => {
    const { host, lastOfType, pass, seeds } = makeAltHostWithSeedCapture();
    await host.handleMessage('A', { type: 'hello' });
    await pass('A', 'r1');
    await host.settled();
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);
    expect(seeds).toHaveLength(1);

    await host.handleMessage('A', { type: 'restart' });

    expect(seeds).toHaveLength(2);
    expect(seeds[1]).not.toBe(seeds[0]);
    expect(lastOfType('A', 'game_state').isComplete).toBe(false);
  });

  it('ADVERSARIAL: the restarted game is genuinely playable from move 0 (not the stale finished runner), and a second restart loops', async () => {
    const { host, lastOfType, pass, seeds } = makeAltHostWithSeedCapture();
    await host.handleMessage('A', { type: 'hello' });
    await pass('A', 'r1');
    await host.settled();
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);

    await host.handleMessage('A', { type: 'restart' });
    expect(lastOfType('A', 'game_state').isComplete).toBe(false);

    await pass('A', 'r2');
    await host.settled();
    expect(lastOfType('A', 'game_state').isComplete).toBe(true);

    await host.handleMessage('A', { type: 'restart' });
    expect(lastOfType('A', 'game_state').isComplete).toBe(false);
    expect(seeds).toHaveLength(3);
    expect(new Set(seeds).size).toBe(3);
  });

  it('#460: a restart naming a seed deals the new game from it, and every frame says which seed its game was dealt from', async () => {
    const { host, lastOfType, seeds } = makeAltHostWithSeedCapture();
    await host.handleMessage('A', { type: 'hello' });
    expect(lastOfType('A', 'game_state').seed).toBe('seed-0');

    await host.handleMessage('A', { type: 'restart', seed: 'deal-7' });

    expect(seeds).toEqual(['seed-0', 'deal-7']);
    expect(lastOfType('A', 'game_state').seed).toBe('deal-7');
    await host.handleMessage('A', { type: 'restart' });
    expect(seeds).toEqual(['seed-0', 'deal-7', 'seed-1']);
  });

  it('#1602: a deal naming a player count deals at that many seats, and a deal naming none keeps the count', async () => {
    const { host, lastOfType, seeds, counts } = makeAltHostWithSeedCapture();
    await host.handleMessage('A', { type: 'hello' });

    await host.handleMessage('A', { type: 'restart', seed: 'deal-7', playerCount: 3 });
    await host.handleMessage('A', { type: 'restart', seed: 'deal-8' });

    expect(seeds).toEqual(['seed-0', 'deal-7', 'deal-8']);
    expect(counts).toEqual([2, 3, 3]);
    expect(lastOfType('A', 'lobby').seats).toHaveLength(3);
  });

  it('#1602: refuses a deal at a player count the game does not seat, saying which it does, and leaves the game as it was', async () => {
    const { host, lastOfType, seeds, counts } = makeAltHostWithSeedCapture();
    await host.handleMessage('A', { type: 'hello' });

    await host.handleMessage('A', { type: 'restart', seed: 'deal-7', playerCount: 5 });

    expect(seeds).toEqual(['seed-0']);
    expect(counts).toEqual([2]);
    expect(lastOfType('A', 'error').message).toBe('This game seats 2 to 4 players, so it cannot be dealt at 5. Choose a count from 2 to 4.');
  });

  it('#460: refuses a blank seed, saying what a seed is, and leaves the game as it was', async () => {
    const { host, lastOfType, seeds } = makeAltHostWithSeedCapture();
    await host.handleMessage('A', { type: 'hello' });

    await host.handleMessage('A', { type: 'restart', seed: '  ' });

    expect(seeds).toEqual(['seed-0']);
    expect(lastOfType('A', 'error').message).toBe(
      'A game is dealt from a seed, any text that is not blank (such as "7" or "opening"). Type one, then deal again.',
    );
  });

  it('#460: a host that starts every game from a recorded state refuses to deal from a seed, and says why', async () => {
    const recorded = succeeded(await executeOp(altDef, { playerCount: 2, seed: 'recorded' }, null, null, { type: 'start' }));
    const { host, lastOfType } = makeAltHostWithSeedCapture({
      seedSnapshot: recorded.snapshot as NonNullable<MultiplayerHostOptions['seedSnapshot']>,
    });
    await host.handleMessage('A', { type: 'hello' });
    expect(lastOfType('A', 'game_state').seed).toBe('recorded');

    await host.handleMessage('A', { type: 'restart', seed: 'deal-7' });

    expect(lastOfType('A', 'error').message).toBe(
      'This `boardsmith dev` starts every game from the recorded state its `--seed <file>` names, so it cannot deal ' +
        'from a seed. Start `boardsmith dev` without `--seed` to deal from one.',
    );
    expect(lastOfType('A', 'game_state').seed).toBe('recorded');
  });

  it('CHARACTERIZATION (already passes pre-fix): a restart with no live session (never started) is still rejected', async () => {
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'never-started',
      executeOp: (gameOptions, snap, pend, op, hostOptions) =>
        executeOp(altDef, gameOptions, snap, pend, op, hostOptions),
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });
    await host.handleMessage('A', { type: 'restart' });
    const err = sent.find((e) => e.msg.type === 'error');
    expect(err?.msg).toMatchObject({ message: 'No game in progress to restart.' });
  });
});

function makeSoloHost() {
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const host = new MultiplayerHost({
    playerCount: 1,
    minPlayers: 1,
    maxPlayers: def.maxPlayers,
    makeSeed: () => 'solo',
    executeOp: (gameOptions, snap, pend, op, hostOptions) => executeOp(def, gameOptions, snap, pend, op, hostOptions),
    send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
  });
  const to = (clientId: string) => sent.filter((e) => e.clientId === clientId).map((e) => e.msg);
  const has = (clientId: string, type: HostOutbound['type']) => to(clientId).some((m) => m.type === type);
  const lastOfType = (clientId: string, type: HostOutbound['type']) =>
    [...to(clientId)].reverse().find((m) => m.type === type) as any;
  return { host, sent, to, has, lastOfType, clear: () => (sent.length = 0) };
}

describe('MultiplayerHost — a 1-seat game has no seat to pick (#150)', () => {
  it('seats a SECOND live client in seat 1 instead of a seat-picker it cannot act on', async () => {
    const { host, has, lastOfType } = makeSoloHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });

    expect(has('B', 'init')).toBe(true);
    expect(lastOfType('B', 'init').seat).toBe(1);
    expect(has('B', 'game_state')).toBe(true);
  });

  it('seats a later SOLO client in seat 1 when the first client has gone away', async () => {
    const { host, has, lastOfType } = makeSoloHost();
    await host.handleMessage('A', { type: 'hello' });
    host.disconnect('A');
    await host.handleMessage('B', { type: 'hello' });

    expect(has('B', 'init')).toBe(true);
    expect(lastOfType('B', 'init').seat).toBe(1);
  });

  it('hands seat 1 wholly to the new client, leaving no dangling reservation for the old one', async () => {
    const { host, lastOfType } = makeSoloHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('A', { type: 'hello' });

    const seat1 = lastOfType('A', 'lobby').seats.find((s: any) => s.seat === 1);
    expect(seat1.mine).toBe(true);
    expect(lastOfType('B', 'lobby').seats.find((s: any) => s.seat === 1).mine).toBe(false);
    expect(seat1.connected).toBe(true);
  });

  it('does NOT auto-seat later clients when there is more than one seat (the real lobby is preserved)', async () => {
    const { host, has, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });

    expect(has('B', 'init')).toBe(false);
    expect(lastOfType('B', 'lobby').seats.find((s: any) => s.seat === 2).held).toBe(false);
  });
});

describe('MultiplayerHost debugging follows who holds the seats (#481)', () => {
  async function ask(t: ReturnType<typeof makeHost>, clientId: string, op: string, payload: Record<string, unknown> = {}) {
    const requestId = `${op}-${Math.random()}`;
    await t.host.handleMessage(clientId, { type: 'server_request', requestId, op, payload });
    const reply = t.to(clientId).find((m) => m.type === 'server_response' && m.requestId === requestId);
    return (reply as Extract<HostOutbound, { type: 'server_response' }>).result;
  }
  const lobbyDebug = (t: ReturnType<typeof makeHost>, clientId: string) =>
    (t.lastOfType(clientId, 'lobby') as { debug: boolean }).debug;

  it('is on for one person alone at the table', async () => {
    const t = makeHost();
    await t.host.handleMessage('A', { type: 'hello' });
    expect(lobbyDebug(t, 'A')).toBe(true);
    expect((await ask(t, 'A', 'debug:history')).success).toBe(true);
    expect((await ask(t, 'A', 'debug:logs')).success).toBe(true);
  });

  it('turns off for everyone the moment a second person takes a seat, and back on when they leave', async () => {
    const t = makeHost();
    await t.host.handleMessage('A', { type: 'hello' });
    await t.host.handleMessage('B', { type: 'hello' });
    await t.host.handleMessage('B', { type: 'join', seat: 2 });

    expect(lobbyDebug(t, 'A')).toBe(false);
    expect(lobbyDebug(t, 'B')).toBe(false);
    for (const [op, payload] of [
      ['debug:history', {}],
      ['debug:logs', {}],
      ['debug:rewind', { actionIndex: 0 }],
      ['debug:shuffle-deck', { deckId: 1 }],
      ['debug:state-at', { actionIndex: 0 }],
      ['debug:deck-view', {}],
      ['debug:deck-view-at', { actionIndex: 0 }],
    ] as const) {
      for (const who of ['A', 'B']) {
        const result = await ask(t, who, op, { ...payload });
        expect(result.success, `${who} ${op}`).toBe(false);
        expect(result.error).toMatch(/debugging is not turned on/i);
      }
    }

    await t.host.handleMessage('B', { type: 'leave' });
    expect(lobbyDebug(t, 'A')).toBe(true);
    expect((await ask(t, 'A', 'debug:history')).success).toBe(true);
  });

  it('stays off while a second person is away but still holds their seat', async () => {
    const t = makeHost();
    await t.host.handleMessage('A', { type: 'hello' });
    await t.host.handleMessage('B', { type: 'hello' });
    await t.host.handleMessage('B', { type: 'join', seat: 2 });
    t.host.disconnect('B');
    expect(lobbyDebug(t, 'A')).toBe(false);
    expect((await ask(t, 'A', 'debug:history')).success).toBe(false);
  });

  it('does not count bot seats as people: one human with --bot seats keeps debugging on', async () => {
    const t = makeHost({ designatedBotSeats: [1] });
    await t.host.handleMessage('A', { type: 'hello' });
    expect(t.lastOfType('A', 'init').seat).toBe(2);
    expect(lobbyDebug(t, 'A')).toBe(true);
    expect((await ask(t, 'A', 'debug:history')).success).toBe(true);
  });

  it('is on for a several-person table when the host forces it (boardsmith dev --debug)', async () => {
    const t = makeHost({ debug: true });
    await t.host.handleMessage('A', { type: 'hello' });
    await t.host.handleMessage('B', { type: 'hello' });
    await t.host.handleMessage('B', { type: 'join', seat: 2 });
    expect(lobbyDebug(t, 'A')).toBe(true);
    expect((await ask(t, 'B', 'debug:history')).success).toBe(true);
  });
});

// A client id lets a page connect as that person, so no frame may name another's.
describe('MultiplayerHost lobby frames carry no client ids', () => {
  it('no lobby frame or getLobby reply names any seat holder; each says only which seat is yours', async () => {
    const t = makeHost();
    await t.host.handleMessage('client-alpha', { type: 'hello' });
    await t.host.handleMessage('client-beta', { type: 'hello' });
    await t.host.handleMessage('client-beta', { type: 'join', seat: 2 });
    await t.host.handleMessage('client-alpha', { type: 'getLobby', requestId: 'q' });
    t.host.disconnect('client-beta');

    const lobbies = t.sent.filter((e) => e.msg.type === 'lobby');
    expect(lobbies.length).toBeGreaterThan(2);
    for (const { clientId, msg } of lobbies) {
      const frame = JSON.stringify(msg);
      expect(frame).not.toContain('"clientId"');
      const other = clientId === 'client-alpha' ? 'client-beta' : 'client-alpha';
      expect(frame).not.toContain(other);
    }

    const forAlpha = t.lastOfType('client-alpha', 'lobby') as { seats: Array<{ seat: number; mine: boolean; held: boolean }> };
    expect(forAlpha.seats.map((s) => [s.seat, s.mine, s.held])).toEqual([[1, true, true], [2, false, true]]);
  });
});

describe('MultiplayerHost in tutorial mode (boardsmith dev --tutorial)', () => {
  function makeTutorialHost() {
    const tutorialDef = {
      ...def,
      bot: {},
      tutorial: { learnerSeat: 2, steps: [{ id: 'pass', gate: { action: 'pass' } }] },
    } satisfies GameDefinitionLike;
    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 1,
      maxPlayers: def.maxPlayers,
      makeSeed: () => 'tutorial',
      tutorial: { choice: true, learnerSeat: 2 },
      executeOp: (gameOptions, snap, pend, op, hostOptions) => executeOp(tutorialDef, gameOptions, snap, pend, op, hostOptions),
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });
    const lastOfType = (clientId: string, type: HostOutbound['type']) =>
      [...sent].reverse().find((e) => e.clientId === clientId && e.msg.type === type)?.msg as any;
    return { host, lastOfType };
  }

  it('seats the first page at the learner seat', async () => {
    const { host, lastOfType } = makeTutorialHost();
    await host.handleMessage('A', { type: 'hello' });
    expect(lastOfType('A', 'init').seat).toBe(2);
  });

  it('keeps every other seat a bot: a page cannot take one', async () => {
    const { host, lastOfType } = makeTutorialHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });

    await host.handleMessage('B', { type: 'join', seat: 1 });

    expect(lastOfType('B', 'joined')).toBeUndefined();
    expect(lastOfType('B', 'error').message).toMatch(/bot/);
  });

  it('refuses Follow active seat, which would let the learner play the bot seats', async () => {
    const { host, lastOfType } = makeTutorialHost();
    await host.handleMessage('A', { type: 'hello' });

    await host.handleMessage('A', { type: 'follow', enabled: true });

    expect(lastOfType('A', 'error').message).toMatch(/tutorial/);
  });
});

describe('MultiplayerHost — run outcome on game_state (#2021)', () => {
  it('includes outcome on finished game_state frames and omits it while running', async () => {
    class RunOutcomeGame extends Game<RunOutcomeGame, Player> {
      constructor(options: GameOptions) {
        super(options);
        this.registerAction(
          Action.create('finish-run').execute(() => {
            this.finish([], { score: 7, summary: '7/8 souls' });
          }),
        );
        this.setFlow({
          root: actionStep({ actions: ['finish-run'], player: (ctx) => ctx.game.getPlayer(1)! }),
        });
      }
    }
    const outcomeDef = {
      gameClass: RunOutcomeGame,
      gameType: 'run-outcome',
      minPlayers: 1,
      maxPlayers: 1,
    } satisfies GameDefinitionLike;

    const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
    const host = new MultiplayerHost({
      playerCount: 1,
      minPlayers: 1,
      maxPlayers: 1,
      makeSeed: () => 'outcome-seed',
      executeOp: (gameOptions, snap, pend, op, hostOptions) => executeOp(outcomeDef, gameOptions, snap, pend, op, hostOptions),
      send: (clientId, msg) => { sent.push({ clientId, msg }); rememberRendered(clientId, msg); },
    });

    await host.handleMessage('A', { type: 'hello' });
    const initialFrame = [...sent].reverse().find((e) => e.msg.type === 'game_state')!.msg as Record<string, unknown>;
    expect(initialFrame.outcome).toBeUndefined();
    expect('outcome' in initialFrame).toBe(false);

    await host.handleMessage('A', {
      type: 'server_request',
      requestId: 'req-1',
      op: 'action',
      payload: { actionName: 'finish-run', args: {}, boundaryKey: clientKey('A') },
    });

    const finalFrame = [...sent].reverse().find((e) => e.msg.type === 'game_state')!.msg as Record<string, unknown>;
    expect(finalFrame.isComplete).toBe(true);
    expect(finalFrame.outcome).toEqual({ score: 7, summary: '7/8 souls' });
  });
});
