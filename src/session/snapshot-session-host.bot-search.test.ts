import { afterEach, describe, it, expect, vi } from 'vitest';
import { executeOp, isReadOnlyOp, STALE_SUBMISSION_MESSAGE, type ExecutableOp, type GameDefinitionLike, type GameStatus, type Op, type OpSuccess } from './stateless-ops.js';
import { BotRunRefusedError, SnapshotSessionHost, type SeatOp, type SnapshotSessionAdapters } from './snapshot-session-host.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';
import { simultaneousRoundsFixtureDefinition } from './testing/fixtures/simultaneous-rounds-fixture.js';
import { fixedDeployDefinition } from './testing/fixtures/timed-step-fixture.js';
import { stubbedGame, stubExecuteOp, succeeded } from './op-result.test-helper.js';
import { ErrorCode } from '../types/protocol.js';
import { Action, Game, Player, simultaneousActionStep, type GameOptions } from '../engine/index.js';

interface Snap {
  v: number;
}

const snap = (v: number): Snap => ({ v });
const answer = (snapshot: Snap, status: Partial<GameStatus> = {}) => ({
  success: true,
  snapshot,
  ...stubbedGame(status),
  playerViews: [null, null],
});

class CommitsUntilAllHaveGame extends Game<CommitsUntilAllHaveGame, Player> {
  committed: number[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<CommitsUntilAllHaveGame>('commit').execute((_args, ctx) => {
        if (!ctx.game.committed.includes(ctx.player.seat)) ctx.game.committed = [...ctx.game.committed, ctx.player.seat];
      }),
    );
    this.setFlow({
      root: simultaneousActionStep<CommitsUntilAllHaveGame>({
        actions: ['commit'],
        allDone: (ctx) => ctx.game.committed.length === ctx.game.players.length,
      }),
    });
  }
}

const commitsUntilAllHaveDefinition: GameDefinitionLike = {
  gameClass: CommitsUntilAllHaveGame,
  gameType: 'commits-until-all-have',
  minPlayers: 2,
  maxPlayers: 2,
};

const seatsOneAndTwoDueAtOnce: Partial<GameStatus> = {
  turnBoundary: { key: 'at-once', dueSeats: [1, 2] },
  yetToMove: [1, 2],
};

interface Search {
  from: number;
  asked: number[];
  roster: number[];
  released: boolean;
  release: (result: unknown) => void;
}

interface HeatmapCompute {
  from: number;
  release: () => void;
  fail: (error: Error) => void;
}

function table(endsGame = false) {
  const searches: Search[] = [];
  const humanReads: number[] = [];
  const botMoves: number[] = [];
  const refuseBot: unknown[] = [];
  const heatmaps: HeatmapCompute[] = [];
  const hints: HeatmapCompute[] = [];
  const holdHeatmapOff = { on: false };
  const slow: Array<() => void> = [];
  const recorded: number[] = [];
  const backgroundErrors: unknown[] = [];
  let roster = [2];
  const search = (from: number, asked: number[]) =>
    new Promise((resolve) => {
      const held: Search = { from, asked, roster, released: false, release: (r) => { held.released = true; resolve(r); } };
      searches.push(held);
    });
  const hint = async (from: number, op: Extract<ExecutableOp, { type: 'hint' }>) => {
    await new Promise<void>((release, fail) => hints.push({ from, release, fail }));
    return { success: true, hintAnnotation: { seat: op.seat, annotation: { text: `from ${from}` } } };
  };
  const humanOp = async (from: number, op: ExecutableOp) => {
    if (op.type === 'hint') return hint(from, op);
    if (op.type === 'action' && op.actionName === 'slow') await new Promise<void>((resolve) => slow.push(resolve));
    humanReads.push(from);
    if (op.type === 'action' && op.actionName === 'dueWithTheBot') return answer(snap(from + 10), seatsOneAndTwoDueAtOnce);
    return answer(snap(from + 10), { isComplete: endsGame });
  };
  const heatmap = async (from: number, op: Extract<ExecutableOp, { type: 'heatmapToggle' }>) => {
    if (op.visible || holdHeatmapOff.on) await new Promise<void>((release, fail) => heatmaps.push({ from, release, fail }));
    return { success: true, heatmapUpdate: { seat: op.seat, visible: op.visible, entries: op.visible ? [{ from }] : [] } };
  };
  const adapters: SnapshotSessionAdapters = {
    playerCount: 2,
    executeOp: stubExecuteOp(async (snapshot, _pending, op) => {
      const from = (snapshot as Snap | null)?.v ?? -1;
      if (op.type === 'start') return answer(snap(0));
      if (op.type === 'botSuggest') return search(from, op.seats.map((s) => s.seat));
      if (op.type === 'action' && op.player === 2) {
        botMoves.push(from);
        return refuseBot.shift() ?? answer(snap(from + 1));
      }
      if (op.type === 'heatmapToggle') return heatmap(from, op);
      return humanOp(from, op);
    }),
    record: () => recorded.push((host.snapshot as unknown as Snap).v),
    push: () => {},
    onBackgroundError: (error) => backgroundErrors.push(error),
  };
  const host = new SnapshotSessionHost(adapters);
  const setRoster = (seats: number[]) => {
    roster = seats;
    host.setBotSeats(seats.map((seat) => ({ seat })));
  };
  setRoster([2]);
  return { host, searches, humanReads, botMoves, refuseBot, heatmaps, hints, holdHeatmapOff, slow, recorded, backgroundErrors, setRoster };
}

type Table = ReturnType<typeof table>;

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function answeredWhileSearching<T>(op: Promise<T>): Promise<T> {
  let answered = false;
  const result = op.then((res) => { answered = true; return res; });
  await settle();
  expect(answered).toBe(true);
  return result;
}

async function untilSearches(t: Table, n: number): Promise<void> {
  await settle();
  expect(t.searches.length).toBe(n);
}

const moved = { success: true, botPlayer: 2, suggestedAction: 'botMove', suggestedArgs: {} };
const nothingDue = { success: true };

async function finish(t: Table, ...work: Promise<unknown>[]): Promise<void> {
  let done = false;
  const all = Promise.all(work).finally(() => { done = true; });
  while (!done) {
    for (const search of t.searches) if (!search.released) search.release(nothingDue);
    t.slow.splice(0).forEach((release) => release());
    await settle();
  }
  await all;
}

const humanMove = (host: SnapshotSessionHost, actionName = 'x') =>
  host.handleOp(1, { type: 'action', actionName, player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) });

describe('a bot search runs outside the one-at-a-time section (#635)', () => {
  it("a human's move made while a bot searches is made and published at once, before the search ends", async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);

    const human = humanMove(t.host);
    await settle();

    expect(t.searches[0].released).toBe(false);
    expect(t.humanReads).toEqual([0]);
    expect((t.host.snapshot as unknown as Snap).v).toBe(10);
    expect(t.recorded.at(-1)).toBe(10);

    await finish(t, pump, human);
  });

  it("a human's pick, one selection of a move, is made and published while a bot searches", async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);

    const pick = t.host.handleOp(1, {
      type: 'selectionStep', player: 1, selectionName: 's', value: 1, actionName: 'x', boundaryKey: boundaryKeyOfHost(t.host),
    });
    await settle();

    expect(t.searches[0].released).toBe(false);
    expect(t.humanReads).toEqual([0]);
    expect(t.recorded.at(-1)).toBe(10);
    await finish(t, pump, pick);
  });

  const humanOps: Array<[string, (host: SnapshotSessionHost) => SeatOp]> = [
    ['a move', (host) => ({ type: 'action', actionName: 'x', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host) })],
    ['a timed seat expiring', (host) => ({ type: 'expireSeat', player: 1, idleAction: 'pass', args: {}, boundaryKey: boundaryKeyOfHost(host) })],
    ['an undo', () => ({ type: 'undo', player: 1 })],
  ];

  it.each(humanOps)(
    'a bot move searched from a position that %s has since changed is thrown away, and the bot moves from the new one',
    async (_name, op) => {
      const t = table();
      await t.host.start();
      const pump = t.host.runBotTurns();
      await untilSearches(t, 1);

      const human = t.host.handleOp(1, op(t.host));
      await settle();
      t.searches[0].release(moved);
      await untilSearches(t, 2);

      expect(t.searches[1].from).toBe(10);
      t.searches[1].release(moved);
      await finish(t, pump, human);

      expect(t.botMoves).toEqual([10]);
      expect(t.recorded).not.toContain(1);
      expect((t.host.snapshot as unknown as Snap).v).toBe(11);
    },
  );

  it('a game that ends while a bot searches takes no bot move and asks for no other search', async () => {
    const t = table(true);
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);

    const human = humanMove(t.host);
    await settle();
    t.searches[0].release(moved);
    await Promise.all([pump, human]);

    expect(t.host.isComplete).toBe(true);
    expect((t.host.snapshot as unknown as Snap).v).toBe(10);
    expect(t.botMoves).toEqual([]);
    expect(t.searches).toHaveLength(1);
  });

  it("after three searches in a row are thrown away, a human's move during the next one is answered at once, and the bot's move is made on the table as it stands (#700)", async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    const humans: Promise<unknown>[] = [];

    for (let i = 0; i < 3; i++) {
      await untilSearches(t, i + 1);
      humans.push(humanMove(t.host));
      await settle();
      t.searches[i].release(moved);
    }

    await untilSearches(t, 4);
    expect(t.searches[3].from).toBe(30);
    succeeded(await answeredWhileSearching(humanMove(t.host)));
    expect(t.searches[3].released).toBe(false);
    expect(t.humanReads).toEqual([0, 10, 20, 30]);

    t.searches[3].release(moved);
    await settle();
    expect(t.botMoves).toEqual([40]);
    expect(t.recorded.slice(-2)).toEqual([40, 41]);

    await finish(t, pump, ...humans);
  });

  async function staleThriceThenMoved(t: Table): Promise<Promise<unknown>[]> {
    const humans: Promise<unknown>[] = [];
    for (let i = 0; i < 4; i++) {
      await untilSearches(t, i + 1);
      humans.push(humanMove(t.host));
      await settle();
      if (i < 3) t.searches[i].release(moved);
    }
    return humans;
  }

  const refusalsOfAMovedTable: Array<[string, unknown]> = [
    ["the game's rules (the move is no longer legal)", { success: false, error: 'That card is gone.', category: 'bundle' }],
    ['a closed round (the move names a round that has ended)', {
      success: false, error: STALE_SUBMISSION_MESSAGE, category: 'protocol', errorCode: ErrorCode.STALE_SUBMISSION,
    }],
  ];

  it.each(refusalsOfAMovedTable)(
    'a move chosen before the table moved and refused by %s is not made, holds no seat back, and the bot searches again (#700)',
    async (_name, refusal) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const t = table();
      await t.host.start();
      const pump = t.host.runBotTurns();
      const humans = await staleThriceThenMoved(t);

      t.refuseBot.push(refusal);
      t.searches[3].release(moved);
      await untilSearches(t, 5);
      expect(t.searches[4].from).toBe(40);
      expect((t.host.snapshot as unknown as Snap).v).toBe(40);

      t.searches[4].release(moved);
      await finish(t, pump, ...humans);
      expect(t.botMoves).toEqual([40, 40]);
      expect((t.host.snapshot as unknown as Snap).v).toBe(41);
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    },
  );

  const answersAboutTheSearchedTable: Array<[string, unknown]> = [
    ['a stalled seat', { success: true, botStalled: { seat: 2, reason: 'The bot found no move.' } }],
    ['a refused search', { success: false, error: 'The bot could not load the game.', category: 'executor' }],
  ];

  it.each(answersAboutTheSearchedTable)(
    'after three stale searches, a fourth that answers %s while the table moves is stale: no seat is held back, nothing is logged, and the bot searches again (#700)',
    async (_name, answer) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const t = table();
      await t.host.start();
      const pump = t.host.runBotTurns();
      const humans = await staleThriceThenMoved(t);

      t.searches[3].release(answer);
      await untilSearches(t, 5);
      expect(t.searches[4].from).toBe(40);
      expect(t.searches[4].asked).toEqual([2]);
      expect(errors).not.toHaveBeenCalled();

      t.searches[4].release(moved);
      await finish(t, pump, ...humans);
      expect(t.botMoves).toEqual([40]);
      errors.mockRestore();
    },
  );

  it("a crash inside the rules while making a move chosen before the table moved is logged at once, holds no seat back, and the bot searches again (#700)", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    const humans = await staleThriceThenMoved(t);

    t.refuseBot.push({ success: false, error: 'Cannot read properties of undefined.', category: 'bundle', errorCode: ErrorCode.ENGINE_ERROR });
    t.searches[3].release(moved);
    await untilSearches(t, 5);
    const logged = errors.mock.calls.map((call) => String(call[0]));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/REJECTED the move the bot chose for seat 2: Cannot read properties of undefined\. \(ENGINE_ERROR\)/);
    expect(logged[0]).toMatch(/searches again/);
    expect(t.searches[4].from).toBe(40);
    expect(t.searches[4].asked).toEqual([2]);

    t.searches[4].release(moved);
    await finish(t, pump, ...humans);
    expect(t.botMoves).toEqual([40, 40]);
    errors.mockRestore();
  });

  it('a bot run whose move, made on a table that moved, throws is reported once, and the human moves stand (#700)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = table();
    await t.host.start();
    succeeded(await humanMove(t.host));
    const humans = await staleThriceThenMoved(t);

    // Rejects only once the host makes the move, as an executor that throws does
    t.refuseBot.push({ then: (_resolve: unknown, reject: (e: Error) => void) => reject(new Error('The executor did not answer in time.')) });
    t.searches[3].release(moved);
    await Promise.all(humans);
    await t.host.settled();

    expect(t.botMoves).toEqual([50]);
    expect(t.backgroundErrors.map((e) => (e as Error).message)).toEqual(['The executor did not answer in time.']);
    expect(errors.mock.calls.filter((call) => String(call[0]).includes('did not answer'))).toHaveLength(1);
    expect((t.host.snapshot as unknown as Snap).v).toBe(50);
    errors.mockRestore();
  });

  it('each search asks the bot seats the table has when it begins, however long it waited for the section', async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    const humans: Promise<unknown>[] = [];
    for (let i = 0; i < 2; i++) {
      await untilSearches(t, i + 1);
      humans.push(humanMove(t.host));
      await settle();
      t.searches[i].release(moved);
    }
    await untilSearches(t, 3);

    humans.push(humanMove(t.host, 'slow'));
    await settle();
    t.searches[2].release(moved);
    await settle();
    humans.push(humanMove(t.host, 'slow'));
    await settle();
    t.slow.shift()!();
    await settle();
    humans.push(humanMove(t.host, 'slow'));
    await settle();
    t.slow.shift()!();
    await settle();

    t.setRoster([]);
    await finish(t, pump, ...humans);

    for (const search of t.searches) expect(search.asked).toEqual(search.roster);
  });

  it('a rules reload that lands while a bot searches makes the search stale, and the bot moves on the new rules', async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);

    const reload = t.host.adoptReloadedRules(async () => ({
      kind: 'restored',
      result: answer(snap(100)) as unknown as OpSuccess<'start'>,
    }));
    await settle();
    t.searches[0].release(moved);
    await untilSearches(t, 2);

    expect(t.searches[1].from).toBe(100);
    t.searches[1].release(moved);
    await finish(t, pump, reload);
    expect(t.botMoves).toEqual([100]);
    expect((t.host.snapshot as unknown as Snap).v).toBe(101);
  });

  it('a wake that arrives while a search finds nothing due makes the bot look again', async () => {
    const t = table();
    await t.host.start();
    const first = t.host.runBotTurns();
    await untilSearches(t, 1);

    const second = t.host.runBotTurns();
    t.searches[0].release(nothingDue);
    await untilSearches(t, 2);

    await finish(t, first, second);
    expect(t.searches).toHaveLength(2);
  });

  it('a host disposed while a bot searches publishes nothing more and asks for no other search', async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);
    const published = t.recorded.length;

    t.host.dispose();
    t.searches[0].release(moved);
    await pump;

    expect(t.recorded).toHaveLength(published);
    expect(t.botMoves).toEqual([]);
    expect(t.searches).toHaveLength(1);
  });
});

describe('a bot in a simultaneous step waits for every human due in it (#1842)', () => {
  const commit = (host: SnapshotSessionHost, player: number): SeatOp => ({
    type: 'action', actionName: 'commit', player, args: {}, boundaryKey: boundaryKeyOfHost(host),
  });

  it('a bot due with a human is not asked until the human has moved, and then commits once', async () => {
    const t = await realTable(simultaneousRoundsFixtureDefinition, 2, [2]);
    const pump = t.host.runBotTurns();
    await settle();
    expect(t.held).toHaveLength(0);
    await pump;

    succeeded(await t.host.handleOp(1, commit(t.host, 1)));
    await settle();
    expect(t.held).toHaveLength(1);
    await t.releaseAll(t.host.settled());

    expect(await t.history()).toEqual([1, 2]);
    expect(t.due.at(-1)).toEqual([1, 2]);
    t.expectEveryChangeAdopted();
  });

  it('with two humans due, the bot waits until both have moved', async () => {
    const t = await realTable(simultaneousRoundsFixtureDefinition, 3, [3]);
    succeeded(await t.host.handleOp(1, commit(t.host, 1)));
    await settle();
    expect(t.held).toHaveLength(0);

    succeeded(await t.host.handleOp(2, commit(t.host, 2)));
    await settle();
    expect(t.held).toHaveLength(1);
    await t.releaseAll(t.host.settled());
    expect(await t.history()).toEqual([1, 2, 3]);
  });

  it('a human still due after moving once holds no bot, so a step that closes only once the bot moves does not hang', async () => {
    const t = await realTable(commitsUntilAllHaveDefinition, 2, [2]);
    succeeded(await t.host.handleOp(1, commit(t.host, 1)));
    expect(t.due.at(-1)).toEqual([1, 2]);
    await settle();
    expect(t.held).toHaveLength(1);
    await t.releaseAll(t.host.settled());

    expect(await t.history()).toEqual([1, 2]);
    expect(t.host.isComplete).toBe(true);
  });

  it('a deadline that hands the idle human to a bot lets every bot move', async () => {
    const t = await realTable(simultaneousRoundsFixtureDefinition, 2, [2]);
    await t.host.runBotTurns();
    t.host.setBotSeats([{ seat: 1 }, { seat: 2 }]);
    const converted = t.host.handleOp(1, { type: 'convertSeatToBot', seat: 1 });
    await t.releaseAll(converted);
    succeeded(await converted);

    expect([...(await t.history()).slice(0, 2)].sort()).toEqual([1, 2]);
    expect(t.host.isComplete).toBe(true);
  });

  it("a deadline that closes the bot's seat while the bot searches lets the bot make its own move first", async () => {
    const t = await realTable(fixedDeployDefinition, 2, [2]);
    const expire = (seat: number) => t.host.handleOp(seat, {
      type: 'expireSeat', player: seat, idleAction: 'commit', args: {}, boundaryKey: boundaryKeyOfHost(t.host),
    });
    succeeded(await expire(1));
    await settle();
    expect(t.held).toHaveLength(1);
    await t.releaseAll(expire(2), t.host.settled());

    const round = t.host.snapshot!.actionHistory.slice(0, 2);
    expect(round.map((entry) => [entry.player, 'timedOut' in entry && entry.timedOut === true])).toEqual([[1, true], [2, false]]);
  });

  it("a deadline that closes the idle human's seat with its idle action lets the bot commit", async () => {
    const t = await realTable(fixedDeployDefinition, 2, [2]);
    succeeded(await t.host.handleOp(1, {
      type: 'expireSeat', player: 1, idleAction: 'commit', args: {}, boundaryKey: boundaryKeyOfHost(t.host),
    }));
    await t.releaseAll(t.host.settled());

    expect(await t.history()).toEqual([1, 2]);
    t.expectEveryChangeAdopted();
  });

  it("a human who undoes a commit while the bot searches holds the bot again: the move it found is never made", async () => {
    const t = await realTable(simultaneousRoundsFixtureDefinition, 2, [2]);
    succeeded(await t.host.handleOp(1, commit(t.host, 1)));
    await settle();
    expect(t.held).toHaveLength(1);

    const undo = t.host.handleOp(1, { type: 'undo', player: 1 });
    await settle();
    expect(t.due.at(-1)).toEqual([1, 2]);
    succeeded(await undo);
    await t.releaseAll(t.host.settled());

    expect(await t.history()).toEqual([]);
    expect(t.held).toHaveLength(0);
    t.expectEveryChangeAdopted();
  });

  it('a move chosen on a table that moved, after three stale searches, is not made once a human is due with the bot again', async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    for (let i = 0; i < 3; i++) {
      await untilSearches(t, i + 1);
      void humanMove(t.host);
      await settle();
      t.searches[i].release(moved);
    }
    await untilSearches(t, 4);
    succeeded(await answeredWhileSearching(humanMove(t.host, 'dueWithTheBot')));

    t.searches[3].release(moved);
    await finish(t, pump);
    expect(t.botMoves).toEqual([]);
    expect(t.searches).toHaveLength(4);
  });
});

describe("a human's op resolves once it is made, not after the bot run it wakes (#698)", () => {
  it("a human's move that hands the turn to a bot resolves while the bot still searches", async () => {
    const t = table();
    await t.host.start();
    let resolved = false;
    const human = humanMove(t.host).then((res) => { resolved = true; return res; });
    await untilSearches(t, 1);

    expect(t.searches[0].released).toBe(false);
    expect(resolved).toBe(true);
    succeeded(await human);
    await finish(t, t.host.settled());
  });

  it('a second move made while the woken bot searches resolves at once too, and the bot moves from it', async () => {
    const t = table();
    await t.host.start();
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);

    succeeded(await humanMove(t.host));
    expect(t.searches[0].released).toBe(false);
    expect((t.host.snapshot as unknown as Snap).v).toBe(20);

    t.searches[0].release(moved);
    await untilSearches(t, 2);
    expect(t.searches[1].from).toBe(20);
    t.searches[1].release(moved);
    await finish(t, t.host.settled());
    expect(t.botMoves).toEqual([20]);
    expect((t.host.snapshot as unknown as Snap).v).toBe(21);
  });

  it('a bot run that throws after a move is logged and handed to onBackgroundError, once; the move stands', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = table();
    await t.host.start();
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);
    t.searches[0].release(Promise.reject(new Error('The executor did not answer in time.')));

    await t.host.settled();
    expect(t.backgroundErrors.map((e) => (e as Error).message)).toEqual(['The executor did not answer in time.']);
    expect(String(errors.mock.calls.at(-1)?.[0])).toMatch(
      /the bot run after seat 1's action failed: The executor did not answer in time\./,
    );
    expect((t.host.snapshot as unknown as Snap).v).toBe(10);

    succeeded(await humanMove(t.host));
    await untilSearches(t, 2);
    t.searches[1].release(moved);
    await finish(t, t.host.settled());
    expect(t.botMoves).toEqual([20]);
    expect(t.backgroundErrors).toHaveLength(1);
    errors.mockRestore();
  });

  it('a bot run that several moves joined, and that throws, is reported once', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = table();
    await t.host.start();
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);
    succeeded(await humanMove(t.host));
    succeeded(await humanMove(t.host));
    t.searches[0].release(Promise.reject(new Error('The executor did not answer in time.')));

    await t.host.settled();
    expect(t.backgroundErrors).toHaveLength(1);
    expect(errors.mock.calls.filter((call) => String(call[0]).includes('did not answer'))).toHaveLength(1);
    errors.mockRestore();
  });

  it("a runBotTurns() that joins a move's bot run, which then throws, is the run's one report", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = table();
    await t.host.start();
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);
    const wake = t.host.runBotTurns();
    succeeded(await humanMove(t.host));
    t.searches[0].release(Promise.reject(new Error('The executor did not answer in time.')));

    await expect(wake).rejects.toThrow('The executor did not answer in time.');
    await t.host.settled();
    expect(t.backgroundErrors).toEqual([]);
    expect(errors.mock.calls.filter((call) => String(call[0]).includes('did not answer'))).toEqual([]);
    errors.mockRestore();
  });

  it('a run several moves joined that throws something other than an Error is reported once', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = table();
    await t.host.start();
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);
    succeeded(await humanMove(t.host));
    succeeded(await humanMove(t.host));
    t.searches[0].release(Promise.reject('executor gone'));

    await t.host.settled();
    expect(t.backgroundErrors).toEqual(['executor gone']);
    errors.mockRestore();
  });

  it('two runs that fail with the same error object are each reported', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const shared = new Error('The executor is unavailable.');
    const t = table();
    await t.host.start();
    for (let i = 0; i < 2; i++) {
      succeeded(await humanMove(t.host));
      await untilSearches(t, i + 1);
      t.searches[i].release(Promise.reject(shared));
      await t.host.settled();
    }
    expect(t.backgroundErrors).toEqual([shared, shared]);
    errors.mockRestore();
  });

  it('settled() waits for work that starts while it waits and outlives the work it began waiting for', async () => {
    const t = table();
    await t.host.start();
    succeeded(await t.host.handleOp(1, { type: 'undo', player: 1 }));
    await untilSearches(t, 1);
    let settled = false;
    const waiting = t.host.settled().then(() => { settled = true; });

    t.host.transientTeachingState.set(1, { heatmap: { visible: true, entries: [] } });
    succeeded(await humanMove(t.host));
    t.searches[0].release(nothingDue);
    await untilSearches(t, 2);
    t.searches[1].release(nothingDue);
    await settle();
    expect(t.heatmaps).toHaveLength(1);
    expect(settled).toBe(false);

    t.heatmaps[0].release();
    await waiting;
    expect(t.host.transientTeachingState.get(1)?.heatmap?.entries).toEqual([{ from: 20 }]);
  });

  it('a host disposed while the bot a move woke searches publishes nothing more, and settles', async () => {
    const t = table();
    await t.host.start();
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);
    const published = t.recorded.length;

    t.host.dispose();
    t.searches[0].release(moved);
    await t.host.settled();

    expect(t.recorded).toHaveLength(published);
    expect(t.botMoves).toEqual([]);
    expect(t.searches).toHaveLength(1);
  });

  it("on a real game: the human's commit is answered and pushed, and the bot's commit follows as a push of its own", async () => {
    const t = await realTable(simultaneousRoundsFixtureDefinition, 2, [2]);
    const human = await t.host.handleOp(1, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(t.host),
    });
    succeeded(human);
    await settle();
    expect(t.held).toHaveLength(1);
    const pushedBeforeBot = t.pushes.length;
    expect(pushedBeforeBot).toBeGreaterThan(0);

    await t.releaseAll(t.host.settled());
    expect((await t.history()).slice(0, 2)).toEqual([1, 2]);
    const botPush = t.pushes[pushedBeforeBot];
    expect(botPush.cause).toBe('change');
    expect(botPush.seats).toContain(1);
    t.expectEveryChangeAdopted();
  });
});

describe('a refused bot move (#635)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const errorLog = () => vi.spyOn(console, 'error').mockImplementation(() => {});

  it("the game's own refusal holds the seat back until the game changes, and says to check the bot's moves", async () => {
    const errors = errorLog();
    const t = table();
    await t.host.start();
    t.refuseBot.push({ success: false, error: 'Seat 2 may never move.', category: 'bundle' });
    const first = t.host.runBotTurns();
    await untilSearches(t, 1);
    t.searches[0].release(moved);
    await first;

    expect(t.botMoves).toEqual([0]);
    expect(String(errors.mock.calls.at(-1)?.[0])).toMatch(/Seat 2 may never move\..*move enumeration/);
    await t.host.runBotTurns();
    expect(t.searches).toHaveLength(1);
  });

  const UNREACHABLE = 'The platform was briefly unreachable. Nothing was lost -- take the same move again.';

  it("a refusal that is not the game's (the platform's, say) fails the run that asked, without holding the seat, so the owner knows to wake the bots again (#1527)", async () => {
    const errors = errorLog();
    const t = table();
    await t.host.start();
    t.refuseBot.push({ success: false, error: UNREACHABLE, category: 'executor' });
    const first = t.host.runBotTurns();
    await untilSearches(t, 1);
    t.searches[0].release(moved);

    await expect(first).rejects.toThrow(/The move the bot chose for seat 2 was refused, not by the game's rules \(executor\): .*briefly unreachable/);
    await expect(first).rejects.not.toThrow(/selections|move enumeration/);
    expect(t.botMoves).toEqual([0]);
    expect(t.searches).toHaveLength(1);

    const second = t.host.runBotTurns();
    await untilSearches(t, 2);
    t.searches[1].release(moved);
    await finish(t, second);
    expect(t.botMoves).toEqual([0, 0]);
    expect((t.host.snapshot as unknown as Snap).v).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it("a refusal that is not the game's, in the bot run a move woke, is handed to onBackgroundError once, so a table whose humans are done is not left waiting (#1527)", async () => {
    const errors = errorLog();
    const t = table();
    await t.host.start();
    t.refuseBot.push({ success: false, error: UNREACHABLE, category: 'executor' });
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);
    t.searches[0].release(moved);
    await t.host.settled();

    expect(t.backgroundErrors.map((e) => (e as Error).message)).toEqual([
      expect.stringMatching(/The move the bot chose for seat 2 was refused, not by the game's rules \(executor\): .*briefly unreachable/),
    ]);
    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringMatching(/the bot run after seat 1's action failed: .*briefly unreachable/),
    ]);
  });

  it("a rules reload whose first bot move is refused other than by the game's rules is still adopted, and the refusal goes to onBackgroundError (#1527)", async () => {
    const errors = errorLog();
    const t = table();
    await t.host.start();
    t.refuseBot.push({ success: false, error: UNREACHABLE, category: 'executor' });
    const reload = t.host.adoptReloadedRules(async () => ({
      kind: 'restored',
      result: answer(snap(100)) as unknown as OpSuccess<'start'>,
    }));
    await untilSearches(t, 1);
    t.searches[0].release(moved);

    expect((await reload).kind).toBe('restored');
    expect((t.host.snapshot as unknown as Snap).v).toBe(100);
    expect(t.backgroundErrors.map((e) => (e as Error).message)).toEqual([expect.stringMatching(/briefly unreachable/)]);
    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringMatching(/the bot run after the rules reload failed: .*briefly unreachable/),
    ]);
  });

  it('a refused search fails the run, says which seats it was for and why, and does not say who refused it', async () => {
    errorLog();
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);
    t.searches[0].release({ success: false, error: 'The bot could not load the game.', category: 'bundle' });

    await expect(pump).rejects.toThrow(/The bot search for seat\(s\) 2 was refused: The bot could not load the game\./);
    await expect(pump).rejects.not.toThrow(/game's rules/);
    expect(t.botMoves).toEqual([]);
  });

  const busy = { success: false, error: 'The executor is busy.', category: 'executor' } as const;

  it('a run failed by a refused search rejects with a BotRunRefusedError that carries the refusal and the seats, so a platform can tell it from a crash (#1531)', async () => {
    errorLog();
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);
    t.searches[0].release(busy);

    const error = await pump.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(BotRunRefusedError);
    expect((error as BotRunRefusedError).refusal).toEqual(busy);
    expect((error as BotRunRefusedError).seats).toEqual([2]);
  });

  it("a run failed by a refused move, in the run a move woke, hands onBackgroundError a BotRunRefusedError for the bot's seat (#1531)", async () => {
    errorLog();
    const t = table();
    await t.host.start();
    t.refuseBot.push(busy);
    succeeded(await humanMove(t.host));
    await untilSearches(t, 1);
    t.searches[0].release(moved);
    await t.host.settled();

    expect(t.backgroundErrors).toHaveLength(1);
    const error = t.backgroundErrors[0];
    expect(error).toBeInstanceOf(BotRunRefusedError);
    expect((error as BotRunRefusedError).refusal).toEqual(busy);
    expect((error as BotRunRefusedError).seats).toEqual([2]);
  });

  it('a run failed by a search that threw is not a BotRunRefusedError, so a platform still treats it as a crash (#1531)', async () => {
    errorLog();
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);
    t.searches[0].release({ then: (_resolve: unknown, reject: (e: Error) => void) => reject(new Error('crash')) });

    const error = await pump.then(() => null, (e: unknown) => e);
    expect(error).toEqual(new Error('crash'));
    expect(error).not.toBeInstanceOf(BotRunRefusedError);
  });

  it('a move found for a seat a human has taken since the search began is never made', async () => {
    const t = table();
    await t.host.start();
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);

    t.setRoster([]);
    t.searches[0].release(moved);
    await finish(t, pump);

    expect(t.botMoves).toEqual([]);
    expect((t.host.snapshot as unknown as Snap).v).toBe(0);
  });
});

describe('a hint or heatmap asked for while a move lands (#742)', () => {
  it('a hint computed on a position the game has left is refused, not stored', async () => {
    const t = table();
    t.setRoster([]);
    await t.host.start();
    const hint = t.host.handleOp(1, { type: 'hint', seat: 1 });
    await settle();
    expect(t.hints.map((h) => h.from)).toEqual([0]);
    succeeded(await humanMove(t.host));

    t.hints[0].release();
    const res = await hint;
    expect(res.success).toBe(false);
    expect(t.host.transientTeachingState.has(1)).toBe(false);
  });

  it('a heatmap turned on and computed on a position the game has left is refused, not stored', async () => {
    const t = table();
    t.setRoster([]);
    await t.host.start();
    const toggle = t.host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: true });
    await settle();
    expect(t.heatmaps.map((h) => h.from)).toEqual([0]);
    succeeded(await humanMove(t.host));

    t.heatmaps[0].release();
    const res = await toggle;
    expect(res.success).toBe(false);
    expect(t.host.transientTeachingState.has(1)).toBe(false);
  });

  it('a heatmap turned off while a move lands is turned off: off does not depend on the position', async () => {
    const t = table();
    t.setRoster([]);
    await t.host.start();
    t.host.transientTeachingState.set(1, { heatmap: { visible: true, entries: [] } });
    t.holdHeatmapOff.on = true;
    const off = t.host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: false });
    await settle();
    expect(t.heatmaps.map((h) => h.from)).toEqual([0]);
    const move = humanMove(t.host);
    await settle();
    expect((t.host.snapshot as unknown as Snap).v).toBe(10);
    expect(t.heatmaps.map((h) => h.from)).toEqual([0, 10]);

    t.heatmaps[0].release();
    succeeded(await off);
    t.heatmaps[1].release();
    await Promise.all([move, t.host.settled()]);
    expect(t.host.transientTeachingState.get(1)?.heatmap).toEqual({ visible: false, entries: [] });
  });
});

describe('a visible heatmap, refreshed after a move (#635)', () => {
  it('moves made while a heatmap computes join that refresh: it computes once more, on the newest position, and stores only that (#676)', async () => {
    const t = table();
    t.setRoster([]);
    await t.host.start();
    t.host.transientTeachingState.set(1, { heatmap: { visible: true, entries: [] } });

    const first = humanMove(t.host);
    await settle();
    expect(t.heatmaps.map((h) => h.from)).toEqual([10]);
    const more = [humanMove(t.host), humanMove(t.host), humanMove(t.host)];
    await settle();
    expect((t.host.snapshot as unknown as Snap).v).toBe(40);
    expect(t.heatmaps.map((h) => h.from)).toEqual([10]);

    t.heatmaps[0].release();
    await settle();
    expect(t.host.transientTeachingState.get(1)?.heatmap?.entries).toEqual([]);
    expect(t.heatmaps.map((h) => h.from)).toEqual([10, 40]);
    t.heatmaps[1].release();
    await Promise.all([first, ...more, t.host.settled()]);
    expect(t.host.transientTeachingState.get(1)?.heatmap?.entries).toEqual([{ from: 40 }]);
    expect(t.heatmaps).toHaveLength(2);
  });

  it('a heatmap compute that fails is logged and handed to onBackgroundError, the move stands, and the next move starts a new compute (#676, #698)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = table();
    t.setRoster([]);
    await t.host.start();
    t.host.transientTeachingState.set(1, { heatmap: { visible: true, entries: [] } });

    succeeded(await humanMove(t.host));
    await settle();
    expect(t.heatmaps.map((h) => h.from)).toEqual([10]);
    t.heatmaps[0].fail(new Error('executor unavailable'));
    await t.host.settled();
    expect(t.backgroundErrors.map((e) => (e as Error).message)).toEqual(['executor unavailable']);
    expect(String(errors.mock.calls.at(-1)?.[0])).toMatch(/heatmap refresh after seat 1's action failed: executor unavailable\. That move was made/);
    expect((t.host.snapshot as unknown as Snap).v).toBe(10);

    succeeded(await humanMove(t.host));
    await settle();
    expect(t.heatmaps.map((h) => h.from)).toEqual([10, 20]);
    t.heatmaps[1].release();
    await t.host.settled();
    expect(t.host.transientTeachingState.get(1)?.heatmap?.entries).toEqual([{ from: 20 }]);
    errors.mockRestore();
  });

  it('a heatmap turned off while it is being refreshed stays off, and nothing is published for it', async () => {
    const t = table();
    t.setRoster([]);
    await t.host.start();
    t.host.transientTeachingState.set(1, { heatmap: { visible: true, entries: [] } });
    const move = humanMove(t.host);
    await settle();
    expect(t.heatmaps.map((h) => h.from)).toEqual([10]);

    succeeded(await t.host.handleOp(1, { type: 'heatmapToggle', seat: 1, visible: false }));
    const published = t.recorded.length;
    t.heatmaps[0].release();
    await Promise.all([move, t.host.settled()]);

    expect(t.host.transientTeachingState.get(1)?.heatmap).toEqual({ visible: false, entries: [] });
    expect(t.recorded).toHaveLength(published);
  });

  it('an undo made while a heatmap is being refreshed leaves it cleared, as every undo does', async () => {
    const t = table();
    t.setRoster([]);
    await t.host.start();
    t.host.transientTeachingState.set(1, { heatmap: { visible: true, entries: [] } });
    const move = humanMove(t.host);
    await settle();
    expect(t.heatmaps.map((h) => h.from)).toEqual([10]);

    succeeded(await t.host.handleOp(1, { type: 'undo', player: 1 }));
    expect((t.host.snapshot as unknown as Snap).v).toBe(20);
    const published = t.recorded.length;
    t.heatmaps[0].release();
    await Promise.all([move, t.host.settled()]);

    expect(t.host.transientTeachingState.has(1)).toBe(false);
    expect(t.heatmaps).toHaveLength(1);
    expect(t.recorded).toHaveLength(published);
  });
});

describe('a bot move whose seat a human takes back while it runs is dropped (#1985)', () => {
  async function botMoveHeld() {
    const options = { playerCount: 3, seed: 'bs1985' };
    const held: Array<{ player: number; release: () => void }> = [];
    const published: string[] = [];
    let persisted = 0;
    const host = new SnapshotSessionHost({
      playerCount: 3,
      debug: true,
      executeOp: stubExecuteOp(async (snapshot, pending, op) => {
        if (op.type === 'action' && op.player !== 1 && held.length === 0) {
          await new Promise<void>((release) => held.push({ player: op.player, release }));
        }
        return executeOp(simultaneousRoundsFixtureDefinition, options, snapshot, pending, op, { debug: true });
      }),
      record: (_views, meta) => published.push(meta.cause),
      push: (_changed, meta) => published.push(meta.cause),
      persist: () => { persisted++; },
    });
    host.setBotSeats([{ seat: 2 }, { seat: 3 }]);
    await host.start();
    succeeded(await host.handleOp(1, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host),
    }));
    await settle();
    expect(held).toHaveLength(1);
    const history = async () =>
      succeeded(await host.handleOp(1, { type: 'debugHistory' })).actionHistory.map((entry) => entry.player);
    return { host, move: held[0]!, published, persisted: () => persisted, history };
  }

  it('a move for a seat no longer a bot is neither applied, published nor persisted', async () => {
    const t = await botMoveHeld();
    const other = t.move.player === 2 ? 3 : 2;
    t.host.setBotSeats([{ seat: other }]);
    const publishedBefore = t.published.length;
    const persistedBefore = t.persisted();
    t.move.release();
    await t.host.settled();

    expect(await t.history()).toEqual([1]);
    expect(t.published.slice(publishedBefore)).toEqual([]);
    expect(t.persisted()).toBe(persistedBefore);
  });

  it('a move for a seat still a bot is dropped once a human is due with it again (#1842)', async () => {
    const t = await botMoveHeld();
    t.host.setBotSeats([{ seat: t.move.player }]);
    const publishedBefore = t.published.length;
    const persistedBefore = t.persisted();
    t.move.release();
    await t.host.settled();

    expect(await t.history()).toEqual([1]);
    expect(t.published.slice(publishedBefore)).toEqual([]);
    expect(t.persisted()).toBe(persistedBefore);
  });

  it('with no human due, a move for a seat no longer a bot is dropped', async () => {
    const t = table();
    await t.host.start();
    let releaseMove!: () => void;
    t.refuseBot.push(new Promise((resolve) => { releaseMove = () => resolve(answer(snap(1))); }));
    const pump = t.host.runBotTurns();
    await untilSearches(t, 1);
    t.searches[0].release(moved);
    await settle();
    expect(t.botMoves).toEqual([0]);

    t.setRoster([]);
    const recordedBefore = t.recorded.length;
    releaseMove();
    await pump;

    expect(t.host.snapshot).toEqual(snap(0));
    expect(t.recorded).toHaveLength(recordedBefore);
  });
});

async function realTable(definition: GameDefinitionLike, playerCount: number, bots: number[]) {
  const options = { playerCount, seed: 'bs635' };
  const held: Array<() => void> = [];
  const due: number[][] = [];
  const changes: Array<{ op: string; snapshot: unknown }> = [];
  const adopted = new Set<unknown>();
  const pushes: Array<{ cause: string; seats: number[] }> = [];
  const host = new SnapshotSessionHost({
    playerCount,
    debug: true,
    executeOp: stubExecuteOp(async (snapshot, pending, op) => {
      if (op.type === 'botSuggest') await new Promise<void>((resolve) => held.push(resolve));
      const res = await executeOp(definition, options, snapshot, pending, op, { debug: true });
      if (res.success && !isReadOnlyOp(op) && 'snapshot' in res) changes.push({ op: op.type, snapshot: res.snapshot });
      return res;
    }),
    record: (_views, meta) => due.push(meta.turnBoundary.dueSeats),
    push: (changed, meta) => pushes.push({ cause: meta.cause, seats: changed.map((c) => c.seat) }),
    persist: (state) => { adopted.add(state.snapshot); },
  });
  host.setBotSeats(bots.map((seat) => ({ seat })));
  await host.start();
  return {
    host,
    held,
    due,
    pushes,
    async releaseAll(...work: Promise<unknown>[]): Promise<void> {
      let done = false;
      const all = Promise.all(work).finally(() => { done = true; });
      while (!done) {
        held.splice(0).forEach((release) => release());
        await settle();
      }
      await all;
    },
    async history(): Promise<Array<number | undefined>> {
      return succeeded(await host.handleOp(1, { type: 'debugHistory' })).actionHistory.map((entry) => entry.player);
    },
    expectEveryChangeAdopted(): void {
      expect(changes.filter((change) => !adopted.has(change.snapshot)).map((change) => change.op)).toEqual([]);
    },
  };
}
