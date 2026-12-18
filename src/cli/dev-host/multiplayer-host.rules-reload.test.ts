import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WebSocket } from 'ws';
import { checkpointCount } from '../../engine/index.js';

import { tableRulesReloadQueue, type TableRuntime } from '../commands/dev-table-runtime.js';
import { gateOf } from './rules-reload-queue.js';
import { boundaryKeyOfView } from '../../session/testing/boundary-stamp.js';
import { createDevHostConnectionHandler } from './connection-handler.js';
import type { WorldHostClock } from './node-world-clock.js';
import { MultiplayerHost, type HostOutbound } from './multiplayer-host.js';
import { DEFAULT_TIME_PER_TURN, TIME_PER_TURN_MS } from '../../session/index.js';
import { manualGraceTimer } from './reconnect-grace.test-helper.js';
import { bundledTable, openTable, tableProject } from './table-host.test-helper.js';
import { buildFailure } from './rules-project.test-helper.js';
import { openSocketPage, serveSockets } from './socket-page.test-helper.js';
import { createDevHostClientMemory } from './test-client-memory.js';
import { pageViews } from './page-frames.test-helper.js';

const clients = createDevHostClientMemory();
beforeEach(() => clients.reset());
afterEach(() => vi.restoreAllMocks());

const FLOWS = {
  three: `sequence(
    actionStep({ name: 'a', actions: ['bump'], turnScope: 'restart' }),
    actionStep({ name: 'b', actions: ['bump'], turnScope: 'restart' }),
    actionStep({ name: 'c', actions: ['bump'], turnScope: 'restart' }),
  )`,
  looped: `sequence(
    loop({ name: 'rounds', maxIterations: 5, do: actionStep({ name: 'a', actions: ['bump'], turnScope: 'restart' }) }),
  )`,
  one: `sequence(actionStep({ name: 'a', actions: ['bump'] }))`,
  turns: `loop({ name: 'rounds', maxIterations: 3, do: eachPlayer({ name: 'turn', do: actionStep({ name: 'a', actions: ['bump'] }) }) })`,
  timed: `sequence(
    loop({ name: 'rounds', maxIterations: 5, do: actionStep({ name: 'a', actions: ['bump'], turnScope: 'restart', timed: true }) }),
  )`,
  clocked: `sequence(
    loop({ name: 'rounds', maxIterations: 5, do: actionStep({ name: 'a', actions: ['level', 'bump'], turnScope: 'restart', timed: true }) }),
  )`,
  clockedThree: `sequence(
    actionStep({ name: 'a', actions: ['level', 'bump'], turnScope: 'restart', timed: true }),
    actionStep({ name: 'b', actions: ['level', 'bump'], turnScope: 'restart', timed: true }),
    actionStep({ name: 'c', actions: ['level', 'bump'], turnScope: 'restart', timed: true }),
  )`,
};

const TURN_MS = TIME_PER_TURN_MS[DEFAULT_TIME_PER_TURN];

const LEVEL_GATE_MS = 5_000;

function rulesSource(args: { step: number; flow: string; seats?: number; demo?: boolean }): string {
  const seats = args.seats ?? 1;
  return [
    "import { Action, Game, Player, actionStep, eachPlayer, loop, sequence, type GameOptions } from 'boardsmith';",
    'export class CounterGame extends Game<CounterGame, Player> {',
    '  count = 0;',
    '  constructor(options: GameOptions) {',
    '    super(options);',
    `    this.registerAction(Action.create('bump').execute(() => { this.count += ${args.step}; }));`,
    `    this.registerAction(Action.create('level').disabled(() => !this.stepOpenFor(${LEVEL_GATE_MS}) && 'Too early.').execute(() => {}));`,
    `    this.setFlow({ root: ${args.flow} });`,
    '  }',
    '}',
    'export const gameDefinition = {',
    '  gameClass: CounterGame,',
    "  gameType: 'rules-reload-counter',",
    `  minPlayers: ${seats},`,
    `  maxPlayers: ${seats},`,
    ...(args.demo === true ? ['  bot: { objectives: () => ({}) },'] : []),
    '};',
  ].join('\n');
}

function counterProject(initial: Parameters<typeof rulesSource>[0]) {
  const project = tableProject('bs-table-rules-reload-', rulesSource(initial));
  return {
    save: (rules: Parameters<typeof rulesSource>[0]) => project.save(rulesSource(rules)),
    load: project.load,
  };
}

type Rules = () => Promise<TableRuntime>;

function counterRules(rules: Parameters<typeof rulesSource>[0]): Promise<Rules> {
  return bundledTable('bs-table-rules-reload-', rulesSource(rules));
}

const START = 1_700_000_000_000;

function fakeClock() {
  let now = START;
  const armed: Array<number | null> = [];
  let due: (() => void) | null = null;
  return {
    clock: {
      now: () => now,
      yieldTurn: async () => {},
      arm(delayMs: number | null, fire: () => void) {
        armed.push(delayMs);
        due = delayMs === null ? null : fire;
      },
    } satisfies WorldHostClock,
    advance(ms: number) {
      now += ms;
    },
    fire() {
      const fire = due;
      due = null;
      fire?.();
    },
    armed,
  };
}

async function openCounterTable(runtime: TableRuntime, clock = fakeClock()) {
  const table = await openTable(runtime, clients, {
    makeSeed: () => 'rules-reload',
    clock: clock.clock,
    idleAction: { name: 'bump' },
  });
  return { ...table, bump: () => table.act('bump') };
}

function shownCount(frames: ReadonlyArray<Record<string, unknown>>): number {
  const view = pageViews(frames).at(-1) as { state: { view: { attributes: { count: number } } } };
  return view.state.view.attributes.count;
}

function shownDisabled(frames: ReadonlyArray<Record<string, unknown>>): Record<string, string> | undefined {
  return (pageViews(frames).at(-1) as { state: { disabledActions?: Record<string, string> } }).state.disabledActions;
}

describe('#343: a table dev host reloads its rules on the server', () => {
  it('runs the edited rule on the next move, from the position the game was in', async () => {
    const project = counterProject({ step: 1, flow: FLOWS.looped });
    const table = await openCounterTable(await project.load());
    await table.bump();
    expect(shownCount(table.frames())).toBe(1);

    project.save({ step: 10, flow: FLOWS.looped });
    const outcome = await table.host.reloadRules((await project.load()).rules);

    expect(outcome?.kind).toBe('restored');
    await table.bump();
    expect(shownCount(table.frames())).toBe(11);
  }, 30_000);

  it('keeps the full checkpoint history across a reload (#504)', async () => {
    // Every bump starts a new turn, so a hosted table would keep only one checkpoint.
    const project = counterProject({ step: 1, flow: FLOWS.looped });
    const table = await openCounterTable(await project.load());
    for (let i = 0; i < 3; i++) await table.bump();

    project.save({ step: 10, flow: FLOWS.looped });
    const outcome = await table.host.reloadRules((await project.load()).rules);

    expect(outcome?.kind).toBe('restored');
    const window = outcome?.kind === 'restored' && outcome.result.success ? outcome.result.snapshot.actionCheckpoints : undefined;
    expect(window?.baseIndex).toBe(0);
    expect(checkpointCount(window)).toBe(4);
  }, 30_000);

  it('rebuilds the game by replaying its moves when the saved position no longer fits the flow', async () => {
    const project = counterProject({ step: 1, flow: FLOWS.three });
    const table = await openCounterTable(await project.load());
    await table.bump();
    await table.bump();

    // The edited flow has no third step, so the position cannot be restored and the history is replayed.
    project.save({ step: 1, flow: FLOWS.looped });
    const outcome = await table.host.reloadRules((await project.load()).rules);

    expect(outcome?.kind).toBe('replayed');
    expect(outcome?.kind === 'replayed' && outcome.moves).toBe(2);
    expect(shownCount(table.frames())).toBe(2);
    const result = await table.bump();
    expect(result?.success).toBe(true);
    expect(shownCount(table.frames())).toBe(3);
    expect(table.errors()).toEqual([]);
  }, 30_000);

  it('tells every client and the terminal when the moves cannot be replayed either', async () => {
    const project = counterProject({ step: 1, flow: FLOWS.three });
    const table = await openCounterTable(await project.load());
    await table.host.handleMessage('spectator', { type: 'hello' });
    await table.host.handleMessage('dev', { type: 'hello' });
    await table.bump();
    await table.bump();

    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A one-move game: the position does not fit, and replay fails since its second move comes after game over.
    project.save({ step: 1, flow: FLOWS.one });
    const outcome = await table.host.reloadRules((await project.load()).rules);

    expect(outcome?.kind).toBe('failed');
    const said = table.errors();
    expect(said.map((e) => e.to).sort()).toEqual(['dev', 'spectator']);
    for (const { message } of said) {
      expect(message).toContain('cannot continue on your edited rules');
      expect(message).toContain('New game');
    }
    expect(printed).toHaveBeenCalledWith(expect.stringContaining('cannot continue on your edited rules'));

    const before = table.sent.length;
    await table.host.handleMessage('dev', { type: 'hello' });
    const replayed = table.sent.slice(before).filter((e) => e.clientId === 'dev').map((e) => e.msg.type);
    expect(replayed.indexOf('error')).toBeGreaterThan(replayed.indexOf('init'));

    const refused = await table.bump();
    expect(refused).toBeUndefined();
    expect(table.errors().at(-1)?.message).toContain('New game');

    await table.host.handleMessage('dev', { type: 'restart' });
    const next = await table.bump();
    expect(next?.success).toBe(true);
    expect(shownCount(table.frames())).toBe(1);
  }, 30_000);

  it("keeps a timed step's deadline across the reload, and gives the next step a whole turn", async () => {
    const project = counterProject({ step: 1, flow: FLOWS.timed });
    const time = fakeClock();
    const table = await openCounterTable(await project.load(), time);
    expect(table.frames().at(-1)?.deadlineAt).toBe(START + TURN_MS);

    time.advance(4_000);
    time.armed.length = 0;
    project.save({ step: 2, flow: FLOWS.timed });
    const outcome = await table.host.reloadRules((await project.load()).rules);

    expect(outcome?.kind).toBe('restored');
    expect(time.armed).toEqual([]);
    expect(table.frames().at(-1)?.deadlineAt).toBe(START + TURN_MS);

    await table.bump();
    expect(time.armed.at(-1)).toBe(TURN_MS);
    expect(table.frames().at(-1)?.deadlineAt).toBe(START + 4_000 + TURN_MS);
  }, 30_000);

  it("measures the open step's clock across the reload at the reload's instant", async () => {
    const project = counterProject({ step: 1, flow: FLOWS.clocked });
    const time = fakeClock();
    const table = await openCounterTable(await project.load(), time);
    expect(shownDisabled(table.frames())).toEqual({ level: 'Too early.' });

    time.advance(LEVEL_GATE_MS);
    project.save({ step: 10, flow: FLOWS.clocked });
    const outcome = await table.host.reloadRules((await project.load()).rules);

    expect(outcome?.kind).toBe('restored');
    expect(shownDisabled(table.frames())).toBeUndefined();
    expect((await table.act('level'))?.success).toBe(true);
  }, 30_000);

  it('says the moves of a game whose rules read the step clock cannot be replayed, and to start a new game', async () => {
    const project = counterProject({ step: 1, flow: FLOWS.clockedThree });
    const table = await openCounterTable(await project.load());
    await table.bump();
    await table.bump();

    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    project.save({ step: 1, flow: FLOWS.clocked });
    const outcome = await table.host.reloadRules((await project.load()).rules);

    expect(outcome?.kind).toBe('failed');
    expect(printed).toHaveBeenCalledWith(expect.stringContaining('the history records no instants'));
    expect(table.errors().at(-1)?.message).toContain('New game');
  }, 30_000);

  it('only swaps the rules when no game is running, so the next start uses them', async () => {
    const project = counterProject({ step: 1, flow: FLOWS.looped });
    const sent: HostOutbound[] = [];
    const host = new MultiplayerHost({
      playerCount: 1,
      minPlayers: 1,
      maxPlayers: 1,
      makeSeed: () => 'rules-reload',
      clock: fakeClock().clock,
      executeOp: (await project.load()).rules.executeOp,
      send: (_clientId, msg) => {
        sent.push(msg);
        clients.remember('dev', msg);
      },
    });

    project.save({ step: 7, flow: FLOWS.looped });
    expect(await host.reloadRules((await project.load()).rules)).toBeNull();

    await host.handleMessage('dev', { type: 'hello' });
    await host.handleMessage('dev', {
      type: 'server_request',
      requestId: 'one',
      op: 'action',
      payload: { actionName: 'bump', args: {}, boundaryKey: clients.key('dev') },
    });
    const frames = sent.filter((m): m is Extract<HostOutbound, { type: 'game_state' }> => m.type === 'game_state');
    expect(shownCount(frames)).toBe(7);
  }, 30_000);
});

// Bundling is slow, so it happens here at collection, where no test timeout applies (#363).
const beforeEdit = await counterRules({ step: 1, flow: FLOWS.looped });
const afterEdit = await counterRules({ step: 10, flow: FLOWS.looped });
const brokenEdit = await buildFailure(tableProject('bs-table-rules-broken-', 'export const gameDefinition = ;').load);

const closing: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

async function serveTable(edit: Rules | Error, before: Rules = beforeEdit, seats = 1) {
  let rebuildWaitsFor: Promise<void> = Promise.resolve();
  const load = async () => {
    await rebuildWaitsFor;
    if (edit instanceof Error) throw edit;
    return edit();
  };
  const running = await before();
  const sockets = new Map<string, WebSocket>();
  const graces = manualGraceTimer();
  const host = new MultiplayerHost({
    reconnectTimer: graces.timer,
    playerCount: seats,
    minPlayers: seats,
    maxPlayers: seats,
    makeSeed: () => 'rules-reload',
    clock: fakeClock().clock,
    executeOp: running.rules.executeOp,
    hostWork: gateOf(() => queue),
    send: (clientId, message) => {
      const socket = sockets.get(clientId);
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
  });
  const queue = tableRulesReloadQueue({ host, running, load });
  const server = await serveSockets(
    createDevHostConnectionHandler({
      mpHost: host,
      clients: sockets,
      queue,
      onError: (error) => {
        throw error;
      },
    }),
  );
  closing.push(server.close, queue.closeRules);
  // Wait for init, which follows the lobby the hello's game start sends, or it answers a later step (#1339).
  const page = await openSocketPage(server.port, 'dev', (f) => f.type === 'init');
  let request = 0;
  const bump = () => {
    const requestId = `bump-${++request}`;
    const drawn = pageViews(page.frames.filter((f) => f.type === 'game_state')).at(-1);
    const answer = page.next((f) => (f.type === 'server_response' || f.type === 'error') && f.requestId === requestId);
    page.send({
      type: 'server_request',
      requestId,
      op: 'action',
      payload: { actionName: 'bump', args: {}, boundaryKey: boundaryKeyOfView(drawn) },
    });
    return answer;
  };
  const count = () => shownCount(page.frames.filter((f) => f.type === 'game_state'));
  const saveHeldUntil = (until: Promise<void>) => {
    rebuildWaitsFor = until;
    return queue.saved('src/rules/index.ts');
  };
  const bumpDuringRebuild = async () => {
    const reloaded = saveHeldUntil(server.received((m) => m.type === 'server_request'));
    const answer = bump();
    await reloaded;
    return answer;
  };
  return { page, server, bump, bumpDuringRebuild, saveHeldUntil, count, graces };
}

describe('#379: a move sent while the edited rules are still building', () => {
  it('waits for the edited rules and runs on them', async () => {
    const table = await serveTable(afterEdit);
    expect(await table.bump()).toMatchObject({ type: 'server_response' });
    await vi.waitFor(() => expect(table.count()).toBe(1));

    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await table.bumpDuringRebuild()).toMatchObject({ type: 'server_response', result: { success: true } });
    await vi.waitFor(() => expect(table.count()).toBe(11));
    await vi.waitFor(() =>
      expect(table.page.frames.filter((f) => f.type === 'rules_reload').map((f) => f.state)).toEqual([
        'reloading',
        'reloaded',
      ]),
    );
  }, 30_000);

  it('refuses the move with the rebuild error when the edit does not build, and stays on the old rules', async () => {
    const table = await serveTable(brokenEdit);
    await table.bump();
    await vi.waitFor(() => expect(table.count()).toBe(1));

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const refused = await table.bumpDuringRebuild();
    expect(refused.type).toBe('error');
    expect(refused.message).toContain('Your edited rules did not load, so this table is still running the ones it had');
    expect(refused.message).toContain(brokenEdit.message);
    await vi.waitFor(() =>
      expect(table.page.frames.filter((f) => f.type === 'rules_reload').at(-1)).toMatchObject({
        state: 'failed',
        message: refused.message,
      }),
    );

    expect(await table.bump()).toMatchObject({ type: 'server_response', result: { success: true } });
    await vi.waitFor(() => expect(table.count()).toBe(2));
  }, 30_000);
});

const timedBefore = await counterRules({ step: 1, flow: FLOWS.timed });
const timedAfter = await counterRules({ step: 10, flow: FLOWS.timed });

const turnsBefore = await counterRules({ step: 1, flow: FLOWS.turns, seats: 2 });
const turnsAfter = await counterRules({ step: 10, flow: FLOWS.turns, seats: 2 });

async function timedTable(edit: Rules | Error) {
  const time = fakeClock();
  const running = await timedBefore();
  const table = await openTable(running, clients, {
    makeSeed: () => 'rules-reload',
    clock: time.clock,
    idleAction: { name: 'bump' },
    hostWork: gateOf(() => queue),
  });
  const queue = tableRulesReloadQueue({
    host: table.host,
    running,
    load: async () => {
      if (edit instanceof Error) throw edit;
      return edit();
    },
  });
  closing.push(queue.closeRules);
  return { ...table, bump: () => table.act('bump'), time, queue };
}

const OUTCOMES = [
  { on: 'the edited rules once they are in place', timed: timedAfter, turns: turnsAfter, count: 11 },
  { on: 'the old rules when the edit does not build', timed: brokenEdit, turns: brokenEdit, count: 2 },
];

function quietTerminal(): void {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
}

describe('#387: a step deadline that runs out while the edited rules are still building', () => {
  quietTerminal();

  it.each(OUTCOMES)('closes the step on $on', async ({ timed, count }) => {
    const table = await timedTable(timed);
    await table.bump();
    expect(shownCount(table.frames())).toBe(1);

    const reloaded = table.queue.saved('src/rules/index.ts');
    table.time.advance(TURN_MS);
    table.time.fire();
    await reloaded;
    await vi.waitFor(() => expect(shownCount(table.frames())).toBe(count));
  }, 30_000);
});

describe('#387: a bot covering a seat whose page closes while the edited rules are still building', () => {
  quietTerminal();

  it.each(OUTCOMES)('moves on $on', async ({ turns, count }) => {
    const table = await serveTable(turns, turnsBefore, 2);
    const p2 = await openSocketPage(table.server.port, 'p2', (f) => f.type === 'lobby');
    const joined = p2.next((f) => f.type === 'joined');
    p2.send({ type: 'join', seat: 2 });
    await joined;
    await table.bump();
    await vi.waitFor(() => expect(table.count()).toBe(1));

    const reloaded = table.saveHeldUntil(table.server.closed());
    p2.socket.close();
    await reloaded;
    await vi.waitFor(() => expect(table.graces.armed()).toHaveLength(1));
    await table.graces.elapse();
    await vi.waitFor(() => expect(table.count()).toBe(count));
  }, 30_000);
});

const demoBefore = await counterRules({ step: 1, flow: FLOWS.looped, demo: true });
const demoAfter = await counterRules({ step: 10, flow: FLOWS.looped, demo: true });

describe('#388: a demo move that comes due while the edited rules are still building', () => {
  quietTerminal();

  it.each([
    { on: 'the edited rules once they are in place', edit: demoAfter, count: 10 },
    { on: 'the old rules when the edit does not build', edit: brokenEdit, count: 1 },
  ])('runs on $on', async ({ edit, count }) => {
    let handedToGate: () => void = () => {};
    const handed = new Promise<void>((resolve) => (handedToGate = resolve));
    const running = await demoBefore();
    const table = await openTable(running, clients, {
      makeSeed: () => 'rules-reload',
      clock: fakeClock().clock,
      hostWork: {
        get reloadPending() {
          return queue.reloadPending;
        },
        hold(work) {
          handedToGate();
          queue.hold(work);
        },
      },
    });
    const moved = () => table.frames().some((frame) => shownCount([frame]) > 0);
    const queue = tableRulesReloadQueue({
      host: table.host,
      running,
      load: async () => {
        await Promise.race([handed, vi.waitFor(() => expect(moved()).toBe(true), { timeout: 10_000 })]);
        if (edit instanceof Error) throw edit;
        return edit();
      },
    });
    closing.push(queue.closeRules);

    await table.ask('demo-start', { delay: 3_600_000 });
    await vi.waitFor(() =>
      expect(table.frames().some((frame) => JSON.stringify(frame.view).includes('"narration"'))).toBe(true),
    );

    const reloaded = queue.saved('src/rules/index.ts');
    // Sent straight to the host, as the demo's own timer fires, not as a page message the queue holds.
    await table.ask('demo-control', { control: 'play', delay: 0 });
    await reloaded;

    await vi.waitFor(() => expect(moved()).toBe(true));
    const first = table.frames().find((frame) => shownCount([frame]) > 0)!;
    expect(shownCount([first])).toBe(count);
    await table.ask('demo-stop', {});
  }, 30_000);
});

describe('#1304: a seat change sent while an edit that will not build is building', () => {
  it('is refused, as it would run bot turns on the rules the edit replaced', async () => {
    const table = await serveTable(brokenEdit, turnsBefore, 2);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    for (const message of [{ type: 'join', seat: 2 }, { type: 'leave' }] as const) {
      const reloaded = table.saveHeldUntil(table.server.received((m) => m.type === message.type));
      const answer = table.page.next((f) => ['error', 'joined', 'lobby'].includes(f.type));
      table.page.send(message);
      await reloaded;
      const refused = await answer;
      expect(refused, message.type).toMatchObject({ type: 'error' });
      expect(refused.message).toContain('Your edited rules did not load, so this table is still running the ones it had');
    }
  }, 30_000);
});
