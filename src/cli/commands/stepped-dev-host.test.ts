import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveRulesWorkers } from '../dev-host/rules-worker.js';
import { pagePlayback } from '../dev-host/page-playback.js';
import { steppedHostHtml } from './dev-stepped.js';
import { startSteppedDevHost, type FromPage, type SeatMode, type SteppedDevHost, type ToPage } from './stepped-dev-host.js';
import { steppedProject } from './stepped-project.test-helper.js';
import { projectSteppedGame, steppedGameChecks } from '../lib/stepped-game.js';

// The worker bundles @boardsmith/engine/stepped and the dev host's table by path; this links the tests to them, loading nothing (#1415).
import.meta.glob(['../../stepped/*.ts', '../dev-host/stepped-*.ts']);

// Each start and reload bundles the rules. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

// Take one to three stones a turn; a take of `throwsAt` throws, as rules being edited may.
const rulesSource = (throwsAt?: number) => `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ stones: value<number>(), turn: value<number>() });
const rules = rulesFor(schema);
export const game = rules.game({
  name: 'Stones',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, turn: 1 }),
  moves: {
    take: rules
      .move({ label: 'Take', who: (state) => state.turn })
      .number('count', ({ state }) => ({ min: 1, max: Math.min(3, state.stones) }))
      .apply(({ draft, picks, seat, end }) => {
        if (picks.count === ${throwsAt ?? 0}) throw new Error('the take is broken');
        draft.stones -= picks.count;
        if (draft.stones === 0) end({ winners: [seat] });
        draft.turn = 3 - seat;
      }),
  },
  bot: { fill: (view) => view, score: () => 0.5 },
});
`;

// Each seat takes a stone in turn, against one 30-second time limit that passes for it.
const timedSource = `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ stones: value<number>(), turn: value<number>() });
const rules = rulesFor(schema);
export const game = rules.game({
  name: 'Timed stones',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, turn: 1 }),
  timer: () => ({ window: 1, seconds: 30, idle: 'pass' }),
  moves: {
    take: rules.move({ label: 'Take', who: (state) => state.turn }).apply(({ draft, seat }) => {
      draft.stones -= 1;
      draft.turn = 3 - seat;
    }),
    pass: rules.move({ label: 'Pass', who: (state) => state.turn }).apply(({ draft, seat }) => {
      draft.turn = 3 - seat;
    }),
  },
});
`;

type Shown = Extract<ToPage, { type: 'table' }>;

// A page that keeps what it is told, and lets a test wait for a table it may not have been sent yet, such as one after a bot's search.
function listening() {
  const told: ToPage[] = [];
  let heard = (): void => {};
  const page = (message: ToPage): void => {
    told.push(message);
    heard();
  };
  const tableWhere = (test: (table: Shown) => boolean): Promise<Shown> =>
    new Promise((resolve) => {
      const look = (): void => {
        const found = told.find((message): message is Shown => message.type === 'table' && test(message));
        if (found === undefined) heard = look;
        else resolve(found);
      };
      look();
    });
  return { told, page, tableWhere };
}

const hosts: SteppedDevHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()));
});

async function hosted(throwsAt?: number, bots: readonly number[] = []) {
  const cwd = steppedProject({ 'src/rules/index.ts': rulesSource(throwsAt) });
  const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots, palette: [] });
  hosts.push(host);
  const { told, page: listener, tableWhere } = listening();
  const page = await host.join(listener);
  let requests = 0;
  const take = async (seat: number, count: number) => {
    const shown = told.filter((message) => message.type === 'table').at(-1)!;
    const step = shown.frames[seat]!.view.offers!.step;
    const requestId = `r${++requests}`;
    await page.receive({ type: 'request', requestId, seat, op: 'play', payload: { move: 'take', picks: { count }, step } } satisfies FromPage);
    return told.find((message) => (message.type === 'answer' || message.type === 'unreachable') && message.requestId === requestId);
  };
  const edit = async (source: string) => {
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), source);
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    return told.at(-1)!;
  };
  return { cwd, host, told, page, take, edit, tableWhere };
}

describe("boardsmith dev's table for a @boardsmith/engine/stepped game", () => {
  it('answers a move the rules throw at as refused, so the page never waits on it', async () => {
    const { take, told } = await hosted(3);
    expect(await take(1, 3)).toEqual({ type: 'answer', requestId: 'r1', result: { ok: false, reason: 'the take is broken' } });
    expect(told.at(-1)).toMatchObject({ type: 'table', notice: 'the take is broken', moves: [] });
  });

  it('answers a move the rules worker stops running at as unreachable, not refused, so the page keeps the move (#2167)', async () => {
    const { take, edit } = await hosted();
    await edit(rulesSource(3).replace("throw new Error('the take is broken')", 'process.exit(1)'));
    expect(await take(1, 3)).toEqual({ type: 'unreachable', requestId: 'r1' });
    expect(await take(1, 1)).toEqual({ type: 'unreachable', requestId: 'r2' });
  });

  it('answers a move the rules worker stops running at while the table is shown as unreachable, not taken (#2167)', async () => {
    const { take, edit } = await hosted();
    await edit(rulesSource().replace("  bot: {", "  derived: { shared: (seen) => (seen.stones < 15 ? process.exit(1) : {}) },\n  bot: {"));
    expect(await take(1, 2)).toEqual({ type: 'unreachable', requestId: 'r1' });
  });

  it('replays the moves into saved rules, and keeps showing the table when the rules throw or do not load', async () => {
    const { take, edit } = await hosted();
    await take(1, 1);
    await take(2, 3);

    expect(await edit(rulesSource(3))).toMatchObject({
      type: 'table',
      at: 1,
      notice: expect.stringMatching(/^Move 2 no longer plays under the changed rules, so the table stands after move 1: the rules threw: the take is broken$/),
      frames: { 1: { view: { data: { stones: 14, turn: 2 } } } },
    });
    expect(await edit('export const game = ;\n')).toMatchObject({ type: 'table', at: 1, notice: expect.stringMatching(/^The rules did not reload: /) });
    expect(await edit(rulesSource())).toMatchObject({ type: 'table', at: 1, notice: 'Reloaded the rules after src/rules/index.ts changed, and replayed the moves.' });
    expect(await take(2, 3)).toMatchObject({ result: { ok: true } });
  });

  it("answers a seat's undo from the engine's undo", async () => {
    const { take, told, page } = await hosted();
    await take(1, 2);
    const step = told.filter((message) => message.type === 'table').at(-1)!.frames[1]!.view.offers!.step;
    await page.receive({ type: 'request', requestId: 'undo', seat: 1, op: 'undo', payload: { step } } satisfies FromPage);
    expect(told.at(-1)).toEqual({ type: 'answer', requestId: 'undo', result: { ok: false, reason: 'Your last move changed what another player may do, so it cannot be taken back.' } });
  });

  it("plays the bot's seat after the move that makes it due, showing the seat's move before the bot's", async () => {
    const { page, take, told, tableWhere } = await hosted(undefined, [2]);
    await page.receive({ type: 'seat', seat: 1, mode: 'seated' });
    expect(await take(1, 1)).toMatchObject({ result: { ok: true } });
    await tableWhere((table) => table.moves.length === 2);
    const tables = told.filter((message) => message.type === 'table');
    expect(tables.at(-2)!.moves).toEqual([{ seat: 1, move: 'take', picks: { count: 1 } }]);
    expect(tables.at(-1)!.moves).toEqual([{ seat: 1, move: 'take', picks: { count: 1 } }, { seat: 2, move: 'take', picks: { count: expect.any(Number) } }]);
    expect(tables.at(-1)!.frames[1]!.view.offers!.moves).toMatchObject([{ move: 'take', available: true }]);
  });

  it('deals each new game from a seed of its own, and tells the page when no time limit is running to run out', async () => {
    const { cwd, page, told } = await hosted();
    await page.receive({ type: 'expire', deadlineAt: null });
    expect(told.at(-1)).toMatchObject({ type: 'table', notice: 'No time limit is running now, so there is no time to run out.' });
    await page.receive({ type: 'restart' });
    await page.receive({ type: 'save' });
    const saved = (told.at(-1) as { notice: string }).notice.match(/^Saved (\S+);/)![1]!;
    expect(JSON.parse(readFileSync(join(cwd, saved), 'utf8'))).toMatchObject({ seed: 'test-1', moves: [] });
  });

  it('sends no deadline for a game with no time limit', async () => {
    const { told } = await hosted();
    expect(told.at(-1)).toMatchObject({ type: 'table', deadlineAt: null, serverNow: expect.any(Number) });
  });

  it("gives every page the time limit's deadline, kept through a reload and a move in the same window, and none once it has run out", async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': timedSource });
    const opened = Date.now();
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const first = told.at(-1) as Extract<ToPage, { type: 'table' }>;
    expect(first.deadlineAt).toBeGreaterThanOrEqual(opened + 30_000);
    expect(first.deadlineAt).toBeLessThanOrEqual(first.serverNow + 30_000);

    const reloaded: ToPage[] = [];
    await host.join((message) => reloaded.push(message));
    expect(reloaded.at(-1)).toMatchObject({ type: 'table', deadlineAt: first.deadlineAt });
    await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'take', picks: {}, step: first.frames[1]!.view.offers!.step } });
    expect(told.filter((message) => message.type === 'table').at(-1)).toMatchObject({ moves: [{ seat: 1, move: 'take' }], deadlineAt: first.deadlineAt });

    await page.receive({ type: 'expire', deadlineAt: first.deadlineAt });
    expect(told.at(-1)).toMatchObject({ type: 'table', moves: [{ move: 'take' }, { expire: 2 }], deadlineAt: null });
  });

  it('starts the time limit again for a new game and saved rules, and runs none at a move gone back to', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': timedSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const last = () => told.filter((message) => message.type === 'table').at(-1)!;
    const runOut = async () => {
      await page.receive({ type: 'expire', deadlineAt: last().deadlineAt });
      expect(last().deadlineAt).toBeNull();
    };

    await runOut();
    await page.receive({ type: 'restart' });
    expect(last()).toMatchObject({ moves: [], deadlineAt: expect.any(Number) });

    await runOut();
    await page.receive({ type: 'travel', to: 0 });
    expect(last()).toMatchObject({ at: 0, deadlineAt: null });

    const saving = Date.now();
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), timedSource.replace('seconds: 30', 'seconds: 600'));
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    expect(last().deadlineAt).toBeGreaterThanOrEqual(saving + 600_000);
  });

  describe('at the deadline (#2204)', () => {
    // Both seats ready up at once on a 30-second clock, then the game waits on one battle; nothing is timed after it.
    const deploySource = `import { defineSchema, perSeat, rulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ ready: perSeat(value<boolean>()), battle: value<boolean>(), fought: value<number>() });
const rules = rulesFor(schema);
const deploying = (state) => (state.battle ? [] : [1, 2].filter((seat) => !state.ready[seat]));
export const game = rules.game({
  name: 'Deploy',
  players: { min: 2, max: 2 },
  setup: ({ perSeat: eachSeat }) => ({ ready: eachSeat(() => false), battle: false, fought: 0 }),
  after: (draft) => {
    if (draft.fought === 0 && draft.ready[1] && draft.ready[2]) draft.battle = true;
  },
  timer: (state) => (deploying(state).length === 0 ? null : { window: 1, seconds: 30, idle: 'ready' }),
  moves: {
    ready: rules.move({ label: 'Ready', who: deploying }).apply(({ draft, seat }) => {
      draft.ready[seat] = true;
    }),
  },
  work: {
    battle: rules.work({
      label: 'the battle',
      input: (state) => (state.battle ? 1 : null),
      advance: () => ({ result: 1 }),
      apply: ({ draft, end }) => {
        draft.battle = false;
        draft.fought += 1;
        end({ draw: true });
      },
    }),
  },
});
`;

    // A host whose clock the test moves: the deadline's timer is set while time is faked, and each step after it waits its turn behind what the timer started.
    async function clocked(source: string) {
      const cwd = steppedProject({ 'src/rules/index.ts': source });
      const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
      hosts.push(host);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const { told, page: listener, tableWhere } = listening();
      const page = await host.join(listener);
      const last = () => told.filter((message): message is Shown => message.type === 'table').at(-1)!;
      const settled = () => page.receive({ type: 'playback', holding: false });
      const pass = async (ms: number) => {
        vi.advanceTimersByTime(ms);
        await settled();
      };
      const play = (seat: number, move: string) => page.receive({ type: 'request', requestId: `${seat}-${move}`, seat, op: 'play', payload: { move, picks: {}, step: last().frames[seat]!.view.offers!.step } });
      return { cwd, host, told, page, last, pass, play, tableWhere };
    }
    afterEach(() => {
      vi.useRealTimers();
    });

    it('readies the idle seat and fights the battle once, when one seat readied and the other did nothing', async () => {
      const { page, last, pass, play, tableWhere } = await clocked(deploySource);
      await page.receive({ type: 'seat', seat: 1, mode: 'seated' });
      await play(1, 'ready');
      await pass(30_000);
      await tableWhere((table) => table.moves.some((step) => 'work' in step));
      await pass(60_000);
      expect(last()).toMatchObject({ moves: [{ seat: 1, move: 'ready' }, { expire: 2, window: 1 }, { work: 'battle' }], deadlineAt: null });
    });

    it('runs the time out once for two pages, a page reloaded and the button pressed early', async () => {
      const { host, page, last, pass } = await clocked(timedSource);
      await host.join(() => {});
      await pass(10_000);
      await page.receive({ type: 'expire', deadlineAt: last().deadlineAt });
      await pass(60_000);
      expect(last().moves).toEqual([{ expire: 1, window: 1 }, { expire: 2, window: 1 }]);
    });

    it('lets no deadline of a game started again, edited or reloaded run out the next one', async () => {
      const { host, cwd, page, last, pass } = await clocked(timedSource);
      const startsAgain: (() => Promise<void>)[] = [
        () => page.receive({ type: 'restart' }),
        () => page.receive({ type: 'edit', data: { stones: 9, turn: 1 } }),
        () => host.reload(join(cwd, 'src', 'rules', 'index.ts')),
      ];
      for (const again of startsAgain) {
        await pass(20_000);
        await again();
        await pass(20_000);
        expect(last().moves).toEqual([]);
        await pass(10_000);
        expect(last().moves).toEqual([{ expire: 1, window: 1 }, { expire: 2, window: 1 }]);
        await page.receive({ type: 'restart' });
      }
    });

    it('leaves a move gone back to in the move list as it stands, and gives a move played from it a full time limit', async () => {
      const { page, last, pass, play } = await clocked(timedSource);
      await play(1, 'take');
      await page.receive({ type: 'travel', to: 0 });
      await pass(60_000);
      expect(last()).toMatchObject({ at: 0, moves: [{ seat: 1, move: 'take' }] });
      expect(last().notice).toBeUndefined();
      await play(1, 'take');
      await pass(20_000);
      expect(last()).toMatchObject({ moves: [{ seat: 1, move: 'take' }], deadlineAt: expect.any(Number) });
    });

    it('runs out no later time limit for a press of the button that crossed the deadline', async () => {
      const { host, page, last, pass } = await clocked(timedSource);
      const shown = last().deadlineAt;
      await pass(30_000);
      const other: ToPage[] = [];
      await host.join((message) => other.push(message));
      await page.receive({ type: 'expire', deadlineAt: shown });
      expect(last()).toMatchObject({
        moves: [{ expire: 1, window: 1 }, { expire: 2, window: 1 }],
        notice: 'The time limit the bar showed has already run out or started again, so dev ran out none. Press Run out the timer again to run out the one it shows now.',
      });
      // Only the tab that pressed the button is told (#2219).
      expect(other.at(-1)).toMatchObject({ type: 'table', moves: { length: 2 } });
      expect(other.at(-1)).not.toHaveProperty('notice');
    });

    it('lets the deadline of a window the table could not be shown after run out none', async () => {
      const { told, pass, play } = await clocked(
        timedSource.replace('timer: () => ({ window: 1,', 'timer: (state) => ({ window: state.stones,').replace('  moves: {', "  derived: { shared: (seen) => (seen.stones < 15 ? (() => { throw new Error('derived is broken'); })() : {}) },\n  moves: {"),
      );
      await play(1, 'take');
      const before = told.length;
      await pass(60_000);
      expect(told.slice(before)).toEqual([]);
    });

    it('tells an idle move the rules throw at once, and sets no deadline again', async () => {
      const { told, last, pass } = await clocked(timedSource.replace('draft.turn = 3 - seat;\n    }),\n  },', "throw new Error('pass is broken');\n    }),\n  },"));
      await pass(30_000);
      await pass(60_000);
      expect(told.filter((message) => message.type === 'table' && message.notice === 'The time ran out, and the rules threw: pass is broken')).toHaveLength(1);
      expect(last()).toMatchObject({ moves: [], deadlineAt: null });
    });
  });

  it("runs each save's rules in a table worker and a search worker of their own, and stops the last ones", async () => {
    const before = liveRulesWorkers();
    const { edit, host } = await hosted();
    await edit(rulesSource());
    await edit(rulesSource());
    expect(liveRulesWorkers()).toBe(before + 2);
    await host.close();
    expect(liveRulesWorkers()).toBe(before);
  });

  it("escapes the game's name in the host page's title", () => {
    expect(steppedHostHtml('A<B & "C"', '/main.ts')).toContain('<title>A&lt;B &amp; &quot;C&quot; (dev)</title>');
  });
});

// Stones for two to four, with the pile's size an option and a bot for the last seat.
const dealtSource = `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ stones: value<number>() });
const rules = rulesFor(schema);
export const game = rules.game({
  name: 'Piles',
  players: { min: 2, max: 4 },
  options: { pile: { type: 'number', label: 'Stones in the pile', default: 15, min: 5, max: 30 } },
  setup: ({ options }) => ({ stones: options.pile }),
  scenarios: { 'Two left': () => ({ stones: 2 }), 'Half the pile': ({ options }) => ({ stones: options.pile / 2 }) },
  moves: { take: rules.move({ label: 'Take', who: () => [1] }).apply(({ draft }) => { draft.stones -= 1; }) },
  bot: { fill: (view) => view, score: () => 0.5 },
});
`;

describe("boardsmith dev's deal from the dev bar", () => {
  it("deals the seed, seat count and options the page asks for, and refuses a seat count that leaves out a bot's seat", async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': dealtSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 3, seed: 'test', carryStore: null, bots: [3], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    await page.receive({ type: 'deal', seed: 'chosen', seats: 4, options: { pile: 9 } });
    expect(table()).toMatchObject({ seats: 4, seed: 'chosen', options: [{ id: 'pile', value: 9 }], frames: { 1: { view: { data: { stones: 9 } } } } });
    await page.receive({ type: 'deal', seed: 'chosen', seats: 2, options: {} });
    expect(table()).toMatchObject({ seats: 4, notice: 'The bot plays seat 3, which a table of 2 does not have. Deal at least 3 seats, or start boardsmith dev with other --bot seats.' });
  });

  it('deals the scenario the page picks, and keeps it through a reload, a new game and a saved recording (#2184)', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': dealtSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    expect(table()).toMatchObject({ scenarios: ['Two left', 'Half the pile'], scenario: null });
    await page.receive({ type: 'deal', seed: 'chosen', seats: 2, options: { pile: 20 }, scenario: 'Half the pile' });
    expect(table()).toMatchObject({ scenario: 'Half the pile', frames: { 1: { view: { data: { stones: 10 } } } } });
    await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'take', picks: {}, step: table().frames[1]!.view.offers!.step } });
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    expect(table()).toMatchObject({ scenario: 'Half the pile', moves: [{ move: 'take' }], frames: { 1: { view: { data: { stones: 9 } } } } });
    await page.receive({ type: 'restart' });
    expect(table()).toMatchObject({ scenario: 'Half the pile', moves: [], frames: { 1: { view: { data: { stones: 10 } } } } });
    await page.receive({ type: 'save' });
    const saved = (told.at(-1) as { notice: string }).notice.match(/^Saved (\S+);/)![1]!;
    expect(JSON.parse(readFileSync(join(cwd, saved), 'utf8'))).toMatchObject({ scenario: 'Half the pile', options: { pile: 20 }, data: { stones: 10 } });
  });

  it('starts the table again from an edit the page sends, kept through a reload and in a saved recording, until a new game deals again (#2185)', async () => {
    const { cwd, host, told, page, take } = await hosted();
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    await take(1, 3);
    await page.receive({ type: 'edit', data: { stones: 4, turn: 2 } });
    expect(table()).toMatchObject({ notice: 'Started the table again from the edited state.', moves: [], data: { stones: 4, turn: 2 } });
    await take(2, 1);
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    expect(table()).toMatchObject({ moves: [{ seat: 2 }], data: { stones: 3, turn: 1 } });
    await page.receive({ type: 'save' });
    const saved = (told.at(-1) as { notice: string }).notice.match(/^Saved (\S+);/)![1]!;
    expect(JSON.parse(readFileSync(join(cwd, saved), 'utf8'))).toMatchObject({ position: { data: { stones: 4, turn: 2 } }, moves: [{ seat: 2 }], data: { stones: 3, turn: 1 } });
    await page.receive({ type: 'restart' });
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    expect(table()).toMatchObject({ moves: [], data: { stones: 15, turn: 1 } });
  });

  it('refuses an edit that leaves out a field the schema declares, naming it, and keeps the table (#2185)', async () => {
    const { told, page, take } = await hosted();
    await take(1, 3);
    await page.receive({ type: 'edit', data: { stones: 4 } });
    expect(told.filter((message) => message.type === 'table').at(-1)).toMatchObject({ notice: 'The edit leaves out turn, which the schema of Stones declares. Give turn a value.', moves: [{ seat: 1 }], data: { stones: 12 } });
  });

  it('deals a new game from what reloaded rules took of the deal, once they drop its scenario or an option (#2184 review F1, F3)', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': dealtSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    await page.receive({ type: 'deal', seed: 'chosen', seats: 2, options: { pile: 20 }, scenario: 'Two left' });
    const rules = join(cwd, 'src', 'rules', 'index.ts');
    writeFileSync(rules, dealtSource.replace("'Two left'", "'Three left'").replace('max: 30', 'max: 18'));
    await host.reload(rules);
    expect(table()).toMatchObject({ scenario: null, options: [{ id: 'pile', value: 15 }] });
    await page.receive({ type: 'restart' });
    expect(table().notice).toBeUndefined();
    expect(table()).toMatchObject({ scenario: null, options: [{ id: 'pile', value: 15 }], frames: { 1: { view: { data: { stones: 15 } } } } });
  });

  it("gives each seat its own colour from the game's palette, as the lobby does, kept through a deal (#2174)", async () => {
    const [red, blue, green, gold] = [
      { id: 'red', label: 'Red', hex: '#b5544e' },
      { id: 'blue', label: 'Blue', hex: '#5a7fa8' },
      { id: 'green', label: 'Green', hex: '#6f9e74' },
      { id: 'gold', label: 'Gold', hex: '#c9a64b' },
    ];
    const cwd = steppedProject({ 'src/rules/index.ts': dealtSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [red!, blue!, green!, gold!] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    expect(table()).toMatchObject({ palette: [red, blue, green, gold], seatColours: [red, blue] });
    await page.receive({ type: 'colour', seat: 1, colour: 'green' });
    expect(table().seatColours).toEqual([green, blue]);
    await page.receive({ type: 'colour', seat: 2, colour: 'green' });
    expect(table()).toMatchObject({ seatColours: [green, blue], notice: 'Seat 1 has Green, and no two seats share a colour. Give seat 1 another colour first.' });
    await page.receive({ type: 'colour', seat: 2, colour: 'pink' });
    expect(table()).toMatchObject({ seatColours: [green, blue], notice: 'boardsmith.json\'s "colorPalette" has no colour pink. Pick one of red, blue, green, gold.' });
    await page.receive({ type: 'deal', seed: 'chosen', seats: 3, options: {} });
    expect(table().seatColours).toEqual([green, blue, red]);
    await page.receive({ type: 'deal', seed: 'chosen', seats: 2, options: {} });
    expect(table().seatColours).toEqual([green, blue]);
  });

  it('refuses a deal with more seats than the palette has colours, as saved rules may seat more than dev started with (#2174)', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': dealtSource });
    const palette = [{ id: 'red', label: 'Red', hex: '#b5544e' }, { id: 'blue', label: 'Blue', hex: '#5a7fa8' }];
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    await page.receive({ type: 'deal', seed: 'chosen', seats: 3, options: {} });
    expect(told.at(-1)).toMatchObject({ seats: 2, seatColours: palette, notice: 'boardsmith.json "colorPalette" has 2 colours, but this deal seats 3 players: give at least one colour per seat, then restart boardsmith dev.' });
  });

  it('gives no seat a colour for a game with no palette, so the board keeps the theme\'s', async () => {
    const { told } = await hosted();
    expect(told.at(-1)).toMatchObject({ type: 'table', palette: [], seatColours: [] });
  });

  it('refuses a new seat count for a campaign, whose seats keep what they carried', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': campaignSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 1, seed: 'test', carryStore: join(cwd, '.boardsmith-dev-store.json'), bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    await page.receive({ type: 'deal', seed: 'chosen', seats: 2, options: {} });
    expect(told.at(-1)).toMatchObject({ seats: 1, notice: 'A campaign keeps what each seat carried, so dev deals it at the 1 seat it started with. Run boardsmith dev --players 2 --reset to start the campaign again at 2.' });
  });

  it('tells each page which seats have a page open, again when one closes', async () => {
    const { host, page, told } = await hosted();
    await page.receive({ type: 'seat', seat: 2, mode: 'seated' });
    expect(told.at(-1)).toMatchObject({ type: 'table', openSeats: [2] });
    const other = await host.join(() => {});
    await other.receive({ type: 'seat', seat: 1, mode: 'seated' });
    expect(told.at(-1)).toMatchObject({ type: 'table', openSeats: [1, 2] });
    other.leave();
    await page.receive({ type: 'playback', holding: false });
    expect(told.filter((message) => message.type === 'table').at(-1)).toMatchObject({ openSeats: [2] });
  });

  it('tells only the page whose message it refuses, not every open tab (#2219)', async () => {
    const { host, told } = await hosted();
    const sender: ToPage[] = [];
    const other = await host.join((message) => sender.push(message));
    const before = told.length;
    await other.receive({ type: 'seat', seat: 3, mode: 'seated' });
    expect(sender.at(-1)).toMatchObject({ type: 'table', notice: 'There is no seat 3 at this table of 2.' });
    // An older page sends no mode, which FromPage no longer allows.
    await other.receive({ type: 'seat', seat: 1 } as unknown as FromPage);
    expect(sender.at(-1)).toMatchObject({ type: 'table', notice: 'The page sent the seat mode undefined, not one of following, seated, againstBots. Reload the page.' });
    expect(told.slice(before)).toMatchObject([{ type: 'table' }, { type: 'table' }]);
    expect(told.slice(before).some((message) => 'notice' in message)).toBe(false);
  });

  it('tells every tab that the rules stopped, though one tab\'s message stopped them (#2219)', async () => {
    const { host, take, edit } = await hosted();
    await edit(rulesSource(3).replace("throw new Error('the take is broken')", 'process.exit(1)'));
    const other: ToPage[] = [];
    await host.join((message) => other.push(message));
    await take(1, 3);
    expect(other.at(-1)).toMatchObject({ type: 'notice', notice: expect.stringContaining('The table could not be shown') });
  });
});

describe("boardsmith dev's bot for a tab that stops following turns (#2205)", () => {
  const tables = (told: readonly ToPage[]) => told.filter((message): message is Shown => message.type === 'table');

  it('seats the bot in the seat no tab has open, which makes the move already due, and gives the seat back once the tab follows again', async () => {
    const { told, page, take, tableWhere } = await hosted();
    await page.receive({ type: 'seat', seat: 1, mode: 'seated' });
    await take(1, 1);
    await page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [2], notice: 'A bot plays seat 2, which no tab has open, while a tab plays against the bots. Switch Follow whose turn it is back on to give it back.' });
    const moved = await tableWhere((table) => table.moves.length === 2);
    expect(moved.moves[0]).toEqual({ seat: 1, move: 'take', picks: { count: 1 } });
    await page.receive({ type: 'seat', seat: 1, mode: 'following' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [], notice: 'The bot no longer plays seat 2.' });
  });

  it('seats no bot while another tab follows whose turn it is, as that tab plays every seat, and says so (#2206 review F4)', async () => {
    const { host, told, page } = await hosted();
    const other = await host.join(() => {});
    await other.receive({ type: 'seat', seat: 2, mode: 'following' });
    await page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [], notice: 'No bot takes a seat while another tab follows whose turn it is, as that tab plays every seat. Switch Follow whose turn it is off in that tab, or close it, to play against the bot.' });
    await other.receive({ type: 'seat', seat: 1, mode: 'following' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [] });
  });

  it('waits a moment before seating the bot in the seat of a tab that closed, as a reloaded tab comes back', async () => {
    const { host, told, page, take, tableWhere } = await hosted();
    const other = await host.join(() => {});
    await other.receive({ type: 'seat', seat: 2, mode: 'seated' });
    await page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    await take(1, 1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      other.leave();
      await page.receive({ type: 'playback', holding: false });
      expect(tables(told).at(-1)).toMatchObject({ bots: [], moves: [{ seat: 1 }] });
      vi.advanceTimersByTime(2000);
    } finally {
      vi.useRealTimers();
    }
    await tableWhere((table) => table.bots.includes(2) && table.moves.length === 2);
  });

  it('moves a tab on a seat a deal drops to seat 1 before the bots take the seats left, and names every seat they take', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': rulesSource().replace('max: 2', 'max: 3') });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 3, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const { told, page, tableWhere } = listening();
    const open = await host.join(page);
    await open.receive({ type: 'seat', seat: 3, mode: 'againstBots' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [1, 2], notice: 'A bot plays seats 1 and 2, which no tab has open, while a tab plays against the bots. Switch Follow whose turn it is back on to give them back.' });
    await tableWhere((table) => table.frames[3]!.ending !== null);
    await open.receive({ type: 'deal', seed: 'two', seats: 2, options: {} });
    expect(tables(told).at(-1)).toMatchObject({ seats: 2, bots: [2], openSeats: [1], moves: [] });
  });

  it('never seats the bot in a seat a tab has open, and keeps the --bot seats when the tab follows again', async () => {
    const { host, told, page } = await hosted();
    const other = await host.join(() => {});
    await other.receive({ type: 'seat', seat: 2, mode: 'seated' });
    await page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [] });

    const named = await hosted(undefined, [2]);
    await named.page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    await named.page.receive({ type: 'seat', seat: 1, mode: 'seated' });
    expect(tables(named.told).at(-1)).toMatchObject({ bots: [2] });
  });

  it('seats no bot in the other seats of a tab that looks at a --bot seat, so the bot never plays both sides (#2206)', async () => {
    const { told, page } = await hosted(undefined, [2]);
    await page.receive({ type: 'seat', seat: 2, mode: 'againstBots' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [2] });
    await page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [2] });
  });

  it('keeps the bot in its seat through a reload of the rules, where it still plays', async () => {
    const { told, page, take, edit, tableWhere } = await hosted();
    await page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    expect(await edit(rulesSource())).toMatchObject({ type: 'table', bots: [2], notice: 'Reloaded the rules after src/rules/index.ts changed, and replayed the moves.' });
    await take(1, 1);
    await tableWhere((table) => table.moves.length === 2);
    expect(tables(told).at(-1)!.bots).toEqual([2]);
  });

  it('says so when the game has no bot to play the other seats, and seats the bot once the rules give the game one', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': timedSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    await page.receive({ type: 'seat', seat: 1, mode: 'againstBots' });
    expect(tables(told).at(-1)).toMatchObject({ bots: [], notice: 'This game has no bot, so no seat is played for you. Give its rules.game a bot (see Bots in the docs) to play against it.' });
    writeFileSync(join(cwd, 'src', 'rules', 'index.ts'), timedSource.replace(/\}\);\n$/, '  bot: { fill: (view) => view, score: () => 0.5 },\n});\n'));
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    expect(tables(told).at(-1)).toMatchObject({ bots: [2] });
  });
});

// A bell that rings a moment after it is struck, run by the world's clock.
const bellSource = `import { defineSchema, worldRulesFor, value, wakes } from '@boardsmith/engine/stepped';
const schema = defineSchema({ rung: value<number>() });
const rules = worldRulesFor(schema, { wakes: wakes<{ ring: null }>() });
export const game = rules.world({
  name: 'Bell',
  seats: 1,
  setup: () => ({ rung: 0 }),
  moves: { strike: rules.move({ label: 'Strike', who: () => [1] }).apply(({ now, wake }) => wake('bell', { at: now + 20, move: 'ring', args: null })) },
  wakes: { ring: rules.wake({ args: () => null, apply: ({ draft }) => { draft.rung += 1; } }) },
});
`;

describe("boardsmith dev's table for a @boardsmith/engine/stepped world with a clock", () => {
  it('runs a wake on real time once it falls due, and shows it in the move list', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': bellSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 1, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    let rang: (shown: ToPage) => void = () => {};
    const rung = new Promise<ToPage>((resolve) => (rang = resolve));
    const page = await host.join((message) => {
      if (message.type === 'table' && message.moves.some((step) => 'wake' in step)) rang(message);
    });
    await page.receive({ type: 'inspect', seats: [1] });
    await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'strike', picks: {}, step: 0 } });
    expect(await rung).toMatchObject({ moves: [{ seat: 1, move: 'strike' }, { wake: 'bell', move: 'ring', args: null }], frames: { 1: { view: { data: { rung: 1 } } } } });
  });

  it('runs the next wake now when the dev bar asks, moving its clock to the wake, and saves a recording boardsmith test replays (#2187)', async () => {
    const HOUR = 3_600_000;
    const cwd = steppedProject({ 'src/rules/index.ts': bellSource.replace("wake('bell', { at: now + 20, move: 'ring', args: null })", `{ wake('first', { at: now + ${HOUR}, move: 'ring', args: null }); wake('second', { at: now + ${2 * HOUR}, move: 'ring', args: null }); }`) });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 1, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    await page.receive({ type: 'inspect', seats: [1] });
    const strike = (requestId: string) => page.receive({ type: 'request', requestId, seat: 1, op: 'play', payload: { move: 'strike', picks: {}, step: table().frames[1]!.view.offers!.step } });
    expect(table().nextWake).toBeNull();
    await strike('r1');
    const struck = (table().moves[0] as { now: number }).now;
    expect(table().nextWake).toBe(struck + HOUR);

    await page.receive({ type: 'wake', at: struck + HOUR });
    expect(table()).toMatchObject({ moves: [{ move: 'strike' }, { wake: 'first', at: struck + HOUR }], nextWake: struck + 2 * HOUR, frames: { 1: { view: { data: { rung: 1 } } } } });
    await page.receive({ type: 'wake', at: struck + HOUR });
    expect(table()).toMatchObject({ moves: { length: 2 }, notice: 'The wake the bar showed is no longer the next one due here, so dev ran none. Press Run next wake again to run the one it shows now.' });
    await page.receive({ type: 'wake', at: struck + 2 * HOUR });
    expect(table()).toMatchObject({ moves: [{ move: 'strike' }, { wake: 'first' }, { wake: 'second', at: struck + 2 * HOUR }], frames: { 1: { view: { data: { rung: 2 } } } } });
    expect(table().nextWake).toBeNull();

    await strike('r2');
    expect((table().moves[3] as { now: number }).now).toBeGreaterThanOrEqual(struck + 2 * HOUR);
    await page.receive({ type: 'save' });
    const config = join(cwd, 'boardsmith.json');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), backend: 'world' }));
    expect(steppedGameChecks(cwd, (await projectSteppedGame(cwd, 'test'))!)).toContain(`Replayed ${table().notice!.match(/^Saved (\S+);/)![1]!}.`);

    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    await strike('r3');
    expect((table().moves[4] as { now: number }).now).toBeGreaterThanOrEqual(struck + 2 * HOUR);

    await page.receive({ type: 'travel', to: 1 });
    expect(table()).toMatchObject({ at: 1, nextWake: null });
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    expect(table()).toMatchObject({ moves: { length: 1 }, nextWake: struck + HOUR });
    await strike('r4');
    expect(table().moves).toMatchObject([{ seat: 1, move: 'strike' }, { seat: 1, move: 'strike' }]);
    expect((table().moves[1] as { now: number }).now).toBeLessThan(struck + HOUR);

    await page.receive({ type: 'restart' });
    await strike('r5');
    expect((table().moves[0] as { now: number }).now).toBeLessThan(struck + HOUR);
  });
});

// A cellar whose crates, each seen by its seat alone, are more than the platform carries once stacked.
const cellarSource = `import { defineSchema, perSeat, worldRulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ crates: perSeat(value<string>(), { see: 'owner' }) });
const rules = worldRulesFor(schema);
export const game = rules.world({
  name: 'Cellar',
  seats: 2,
  setup: () => ({ crates: { 1: '', 2: '' } }),
  moves: {
    stack: rules.move({ label: 'Stack', who: () => [1, 2] }).apply(({ draft, seat }) => { draft.crates[seat] += 'c'.repeat(5 * 1024 * 1024); }),
    wave: rules.move({ label: 'Wave', who: () => [1, 2] }).apply(() => {}),
  },
});
`;

describe("boardsmith dev's table for a @boardsmith/engine/stepped world too big for the platform", () => {
  it('sends the page the warning for a seat no page shows, and prints it once each time the world becomes too big', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': cellarSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const { told, page: listener } = listening();
    const page = await host.join(listener);
    await page.receive({ type: 'seat', seat: 1, mode: 'seated' });
    const printed = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const shown = () => told.filter((message) => message.type === 'table').at(-1)!;
      const play = (seat: number, move: string, step: number) => page.receive({ type: 'request', requestId: move, seat, op: 'play', payload: { move, picks: {}, step } });
      const warning = "The platform would refuse this world as it stands: what seat 2 sees of the world may take 10.00 MB, over the 7.94 MB the platform carries. For the game's developer: show each seat fewer or smaller partitions.";
      expect(shown().tooBig).toBeNull();
      await play(2, 'stack', 0);
      expect(shown().tooBig).toBe(warning);
      await play(1, 'wave', shown().frames[1]!.view.offers!.step);
      expect(shown()).toMatchObject({ at: shown().moves.length, tooBig: warning });
      expect(printed.mock.calls).toEqual([[expect.stringContaining(warning)]]);
      await play(2, 'stack', 1);
      expect(shown().tooBig).toContain('may take 20.00 MB');
      expect(printed).toHaveBeenCalledTimes(1);
      const back = shown().moves.findIndex((step) => 'move' in step);
      await page.receive({ type: 'travel', to: back });
      expect(shown().tooBig).toBeNull();
      await page.receive({ type: 'travel', to: back + 1 });
      expect(shown().tooBig).toBe(warning);
      expect(printed).toHaveBeenCalledTimes(2);
    } finally {
      printed.mockRestore();
    }
  });
});

// A porch that notes who comes and goes, run by the host as pages open and close.
const porchSource = `import { defineSchema, worldRulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ comings: value<string[]>() });
const rules = worldRulesFor(schema);
export const game = rules.world({
  name: 'Porch',
  seats: 2,
  setup: () => ({ comings: [] }),
  moves: { wave: rules.move({ label: 'Wave', who: () => [1, 2] }).apply(() => {}) },
  presence: {
    arrive: ({ draft, seat }) => { draft.comings = [...draft.comings, 'arrive ' + seat]; },
    depart: ({ draft, seat }) => { draft.comings = [...draft.comings, 'depart ' + seat]; },
    leave: ({ draft, seat }) => { draft.comings = [...draft.comings, 'leave ' + seat]; },
  },
});
`;

describe("boardsmith dev's table for a @boardsmith/engine/stepped world with presence handlers", () => {
  it("runs arrive when a seat's first page opens, depart once its last has stayed closed, and leave when it is given up", async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': porchSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const shown: ToPage[] = [];
    let waiting: { readonly until: number; readonly resolve: () => void } | null = null;
    const comings = () => {
      const table = shown.filter((message) => message.type === 'table').at(-1);
      return table === undefined ? [] : (table.frames[1]!.view.data as { comings: string[] }).comings;
    };
    const told = (count: number) =>
      new Promise<void>((resolve) => {
        waiting = { until: count, resolve };
        if (comings().length >= count) resolve();
      });
    const watch = (message: ToPage) => {
      shown.push(message);
      if (waiting !== null && comings().length >= waiting.until) waiting.resolve();
    };
    const first = await host.join(watch);
    await first.receive({ type: 'seat', seat: 1, mode: 'seated' });
    const second = await host.join(() => {});
    await second.receive({ type: 'seat', seat: 1, mode: 'seated' });
    await second.receive({ type: 'seat', seat: 2, mode: 'seated' });
    expect(comings()).toEqual(['arrive 1', 'arrive 2']);

    await first.receive({ type: 'leave', seat: 1 });
    expect(comings()).toEqual(['arrive 1', 'arrive 2', 'leave 1', 'arrive 1']);

    second.leave();
    await told(5);
    expect(comings()).toEqual(['arrive 1', 'arrive 2', 'leave 1', 'arrive 1', 'depart 2']);
    expect(shown.at(-1)).toMatchObject({ type: 'table', isWorld: true });
  });

  it('works out the seats taken or ticked in a Debug panel, until it is unticked or its page closes, telling no other page (#2267)', async () => {
    const { host, table, count } = await porch();
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const seats = () => Object.keys(told.filter((message) => message.type === 'table').at(-1)!.frames);
    const before = count();
    await page.receive({ type: 'inspect', seats: [] });
    expect(seats()).toEqual(['1']);
    await page.receive({ type: 'inspect', seats: [2] });
    expect(seats()).toEqual(['1', '2']);
    expect(told.at(-1)).toMatchObject({ openSeats: [], moves: [], players: [] });
    expect(count()).toBe(before);
    page.leave();
    const next = await host.join(() => {});
    await next.receive({ type: 'seat', seat: 1, mode: 'seated' });
    expect(Object.keys(table().frames)).toEqual(['1']);
  });

  it('shows every page the table again once a seat that cannot be shown is unticked (#2267)', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': porchSource.replace("  moves:", "  derived: { mine: (_view, seat) => { if (seat === 2) throw new Error('no porch light'); return {}; } },\n  moves:") });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
    hosts.push(host);
    const [one, two]: ToPage[][] = [[], []];
    const first = await host.join((message) => one!.push(message));
    await first.receive({ type: 'seat', seat: 1, mode: 'seated' });
    const second = await host.join((message) => two!.push(message));
    await second.receive({ type: 'inspect', seats: [2] });
    expect(two!.at(-1)).toMatchObject({ type: 'notice', notice: expect.stringContaining('no porch light') });
    expect(one!.at(-1)!.type).toBe('table');
    await first.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'wave', picks: {}, step: 0 } });
    expect(one!.filter((message) => message.type !== 'answer').at(-1)!.type).toBe('notice');
    await second.receive({ type: 'inspect', seats: [] });
    expect(one!.at(-1)).toMatchObject({ type: 'table', moves: [{ presence: 'arrive' }, { move: 'wave' }] });
  });

  it('never seats a page that closed before its seat message ran', async () => {
    const { host, comings } = await porch();
    const watcher = await host.join(() => {});
    await watcher.receive({ type: 'seat', seat: 1, mode: 'seated' });
    const closed = await host.join(() => {});
    closed.leave();
    await closed.receive({ type: 'seat', seat: 2, mode: 'seated' });
    await watcher.receive({ type: 'seat', seat: 1, mode: 'seated' });
    expect(comings()).toEqual(['arrive 1']);
  });

  it('arrives a seat whose page is open once a move made back in time drops the arrive it had', async () => {
    const { host, comings, moves } = await porch();
    const page = await host.join(() => {});
    await page.receive({ type: 'seat', seat: 1, mode: 'seated' });
    await page.receive({ type: 'travel', to: 0 });
    await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'wave', picks: {}, step: 0 } });
    expect(moves()).toEqual(['wave', 'arrive 1']);
    expect(comings()).toEqual(['arrive 1']);
  });
});

// A campaign of one take: each sitting carries on the count of sittings played.
const campaignSource = `import { defineSchema, rulesFor, value, type Json } from '@boardsmith/engine/stepped';
const schema = defineSchema({ sittings: value<number>() });
const rules = rulesFor(schema);
function count(stored: Json): number {
  if (typeof stored !== 'number') throw new Error('The count of sittings is a number.');
  return stored;
}
export const game = rules.game({
  name: 'Sittings',
  players: { min: 1, max: 1 },
  carry: { shared: count, of: (state) => ({ shared: state.sittings }) },
  setup: ({ carried }) => ({ sittings: (carried?.shared ?? 0) + 1 }),
  moves: {
    finish: rules.move({ label: 'Finish', who: () => 1 }).apply(({ end }) => {
      end({ draw: true });
    }),
  },
});
`;

describe("boardsmith dev's campaign", () => {
  it('carries what an ended sitting leaves into the next, kept in the project folder for the next run of the host', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': campaignSource });
    const store = join(cwd, '.boardsmith-dev-store.json');
    const open = async () => {
      const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 1, seed: 'test', carryStore: store, bots: [], palette: [] });
      hosts.push(host);
      const told: ToPage[] = [];
      const page = await host.join((message) => told.push(message));
      const table = () => told.filter((message) => message.type === 'table').at(-1)!;
      return { page, table, sittings: () => (table().frames[1]!.view.data as { sittings: number }).sittings };
    };
    const first = await open();
    expect(first.sittings()).toBe(1);
    await first.page.receive({ type: 'restart' });
    expect(first.table().notice).toBeUndefined();
    await first.page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'finish', picks: {}, step: first.table().frames[1]!.view.offers!.step } });
    await first.page.receive({ type: 'restart' });
    expect(first.table()).toMatchObject({ notice: 'Started the next sitting with what the last one carried, kept in .boardsmith-dev-store.json.', moves: [] });
    expect(first.sittings()).toBe(2);
    expect(JSON.parse(readFileSync(store, 'utf8'))).toEqual({ carried: { shared: 1, seats: { 1: null } } });

    const again = await open();
    expect(again.sittings()).toBe(2);
  });

  it('carries nothing from a sitting dealt from a scenario, and deals the scenario again (#2184 review F4)', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': campaignSource.replace('  moves: {', "  scenarios: { 'Tenth sitting': () => ({ sittings: 10 }) },\n  moves: {") });
    const store = join(cwd, '.boardsmith-dev-store.json');
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 1, seed: 'test', carryStore: store, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    await page.receive({ type: 'deal', seed: 'test', seats: 1, options: {}, scenario: 'Tenth sitting' });
    await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'finish', picks: {}, step: table().frames[1]!.view.offers!.step } });
    await page.receive({ type: 'restart' });
    expect(table()).toMatchObject({ scenario: 'Tenth sitting', notice: 'A sitting dealt from a scenario carries nothing into the campaign, so this one deals the scenario again.', frames: { 1: { view: { data: { sittings: 10 } } } } });
    expect(existsSync(store)).toBe(false);
  });
  it('carries nothing from a sitting started from an edit, and deals it again (#2185)', async () => {
    const cwd = steppedProject({ 'src/rules/index.ts': campaignSource });
    const store = join(cwd, '.boardsmith-dev-store.json');
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 1, seed: 'test', carryStore: store, bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    await page.receive({ type: 'edit', data: { sittings: 10 } });
    await page.receive({ type: 'restart' });
    expect(table()).toMatchObject({ notice: 'A sitting started from an edit carries nothing into the campaign, so this one is dealt again.', data: { sittings: 1 } });
    expect(existsSync(store)).toBe(false);
  });
});

describe("boardsmith dev's New game", () => {
  it('keeps dealing from the seed it had when a new game fails to start, through a reload of the rules', async () => {
    const refusing = campaignSource.replace("setup: ({ carried }) => ({", "setup: ({ carried }) => carried !== null ? (() => { throw new Error('no second sitting'); })() : ({");
    const cwd = steppedProject({ 'src/rules/index.ts': refusing });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 1, seed: 'test', carryStore: join(cwd, '.boardsmith-dev-store.json'), bots: [], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const table = () => told.filter((message) => message.type === 'table').at(-1)!;
    await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'finish', picks: {}, step: table().frames[1]!.view.offers!.step } });
    await page.receive({ type: 'restart' });
    expect(table().notice).toMatch(/no second sitting/);
    await host.reload(join(cwd, 'src', 'rules', 'index.ts'));
    await page.receive({ type: 'save' });
    const saved = table().notice!.match(/^Saved (\S+);/)![1]!;
    expect(JSON.parse(readFileSync(join(cwd, saved), 'utf8'))).toMatchObject({ seed: 'test', moves: [{ move: 'finish' }] });
  });
});

async function porch() {
  const cwd = steppedProject({ 'src/rules/index.ts': porchSource });
  const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [], palette: [] });
  hosts.push(host);
  const shown: ToPage[] = [];
  const viewer = await host.join((message) => shown.push(message));
  await viewer.receive({ type: 'inspect', seats: [1] });
  const table = () => shown.filter((message) => message.type === 'table').at(-1)!;
  return {
    host,
    table,
    count: () => shown.length,
    comings: () => (table().frames[1]!.view.data as { comings: string[] }).comings,
    moves: () => table().moves.map((step) => ('presence' in step ? `${step.presence} ${step.seat}` : 'move' in step ? step.move : JSON.stringify(step))),
  };
}

// Stones whose every take emits a battle for the seats to play back, against a bot in seat 2; seat 1 may also shout to one seat at any time.
const battleSource = `import { defineSchema, events, rulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ stones: value<number>(), turn: value<number>() });
const rules = rulesFor(schema, { events: events<{ type: 'battle' }>() });
export const game = rules.game({
  name: 'Battles',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, turn: 1 }),
  moves: {
    take: rules.move({ label: 'Take', who: (state) => state.turn }).apply(({ draft, seat, emit, end }) => {
      draft.stones -= 1;
      if (draft.stones === 0) end({ winners: [seat] });
      draft.turn = 3 - seat;
      emit({ type: 'battle' });
    }),
    shout: rules
      .move({ label: 'Shout', who: () => 1 })
      .number('to', () => ({ min: 1, max: 2 }))
      .apply(({ emit, picks }) => {
        emit({ type: 'battle' }, { to: [picks.to] });
      }),
  },
  bot: { fill: (view) => view, candidates: () => [{ move: 'take', picks: {} }], score: () => 0.5 },
});
`;

describe("boardsmith dev's bot and a board's playback", () => {
  async function battle() {
    const cwd = steppedProject({ 'src/rules/index.ts': battleSource });
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [2], palette: [] });
    hosts.push(host);
    const told: ToPage[] = [];
    const page = await host.join((message) => told.push(message));
    const { told: watched, page: watching, tableWhere } = listening();
    await host.join(watching);
    await page.receive({ type: 'seat', seat: 1, mode: 'seated' });
    const last = () => told.filter((message) => message.type === 'table').at(-1)!;
    const moves = () => watched.filter((message) => message.type === 'table').at(-1)!.moves.length;
    let requests = 0;
    const play = (move: string, picks: Readonly<Record<string, number>>) => page.receive({ type: 'request', requestId: `r${++requests}`, seat: 1, op: 'play', payload: { move, picks, step: last().frames[1]!.view.offers!.step } });
    const take = () => play('take', {});
    const shout = (to: number) => play('shout', { to });
    const botMoved = () => tableWhere((table) => table.moves.some((step) => 'seat' in step && 'move' in step && step.seat === 2));
    return { page, watched, last, moves, take, shout, botMoved };
  }

  it("waits for the seat's page to say whether it plays back a move's events, and for the playback to end, before the bot moves", async () => {
    const { page, last, moves, take, botMoved } = await battle();
    await take();
    expect(moves()).toBe(1);
    await page.receive({ type: 'playback', holding: true, eventsId: last().eventsId });
    expect(moves()).toBe(1);
    await page.receive({ type: 'playback', holding: false, eventsId: last().eventsId });
    await botMoved();
  });

  describe("with events from the setup: one both seats hear and one for seat 2's eyes only (#2265)", () => {
    const dealing = "  after: (draft, { emit }) => { if (draft.stones === 15) { emit({ type: 'battle' }); emit({ type: 'battle' }, { to: [2] }); } },\n  moves: {";
    const [toOne, toTwo] = [[{ type: 'battle' }], [{ type: 'battle' }, { type: 'battle' }]];

    async function dealt(bots: readonly number[] = []) {
      const cwd = steppedProject({ 'src/rules/index.ts': battleSource.replace('  moves: {', dealing) });
      const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots, palette: [] });
      hosts.push(host);
      const open = async (seat: number, mode: SeatMode = 'seated') => {
        const { told, page: listener, tableWhere } = listening();
        const page = await host.join(listener);
        await page.receive({ type: 'seat', seat, mode });
        const last = () => told.filter((message) => message.type === 'table').at(-1)!;
        return { page, last, tableWhere, events: () => last().frames[seat]!.events };
      };
      return { open, reload: () => host.reload(join(cwd, 'src', 'rules', 'index.ts')) };
    }

    it('hands each seat them once, with its first view, and none after a reload', async () => {
      const { open, reload } = await dealt();
      const one = await open(1);
      expect(one.events()).toEqual(toOne);
      const two = await open(2);
      expect(two.events()).toEqual(toTwo);
      expect(one.events()).toEqual([]);
      await one.page.receive({ type: 'restart' });
      expect([one.events(), two.events()]).toEqual([toOne, toTwo]);
      await reload();
      expect([one.events(), two.events()]).toEqual([[], []]);
    });

    it('hands them out before a bot in the first seat moves, which waits for their playback', async () => {
      const { open } = await dealt([1]);
      const { page, last, events, tableWhere } = await open(2);
      expect(last().moves).toEqual([]);
      expect(events()).toEqual(toTwo);
      await page.receive({ type: 'playback', holding: false, eventsId: last().eventsId });
      expect((await tableWhere(({ moves }) => moves.length > 0)).moves).toMatchObject([{ seat: 1, move: 'take' }]);
    });

    it('keeps them for a frame still loading, the bot waiting, but not once the game is dealt again', async () => {
      const { open } = await dealt();
      const { page, last, tableWhere } = await open(1, 'againstBots');
      const frame = pagePlayback();
      expect(frame.shown(last(), 1, false)).toBeUndefined();
      await page.receive({ type: 'restart' });
      expect(frame.shown(last(), 1, false)).toBeUndefined();
      await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'take', picks: {}, step: 0 } });
      expect(last().moves).toHaveLength(1);
      expect(frame.shown(last(), 1, false)).toBeUndefined();
      expect(frame.loaded()).toEqual([{ type: 'battle' }, { type: 'battle' }]);
      expect(frame.loaded()).toEqual([]);
      await page.receive({ type: 'playback', holding: false, eventsId: frame.ended(frame.playing)! });
      await tableWhere(({ moves }) => moves.length === 2);
    });
  });

  it("keeps waiting when the page's answer is to events older than the last it was sent", async () => {
    const { page, last, moves, take } = await battle();
    await take();
    await page.receive({ type: 'playback', holding: false, eventsId: last().eventsId - 1 });
    expect(moves()).toBe(1);
  });

  it('lets the bot move once the only page holding it closes, even with its playback message still waiting its turn', async () => {
    const { page, last, take, botMoved } = await battle();
    await take();
    const queued = page.receive({ type: 'playback', holding: true, eventsId: last().eventsId });
    page.leave();
    await queued;
    await botMoved();
  });

  it('plays on once a page whose frame reloads for its new seat answers the tables sent for its seat before, as its seat message waited its turn (#2183)', async () => {
    const { page, last, moves, take, shout, botMoved } = await battle();
    const frame = pagePlayback();
    frame.reloaded();
    await take();
    const answers = [frame.shown(last(), 2, false)];
    await shout(1);
    answers.push(frame.shown(last(), 2, false));
    await page.receive({ type: 'seat', seat: 2, mode: 'seated' });
    expect(moves()).toBe(2);
    for (const eventsId of answers) if (eventsId !== undefined) await page.receive({ type: 'playback', holding: false, eventsId });
    await botMoved();
  });

  it('keeps the bots waiting while a page that changed seat plays back what its new seat was sent, then plays on once it ends (#2183)', async () => {
    const { page, last, moves, take, shout, botMoved } = await battle();
    const frame = pagePlayback();
    await take();
    const playing = last().eventsId;
    expect(frame.shown(last(), 2, true)).toBeUndefined();
    await shout(1);
    expect(frame.shown(last(), 2, true)).toBeUndefined();
    await page.receive({ type: 'seat', seat: 2, mode: 'seated' });
    expect(moves()).toBe(2);
    await page.receive({ type: 'playback', holding: false, eventsId: playing });
    expect(moves()).toBe(2);
    await page.receive({ type: 'playback', holding: false, eventsId: frame.ended(playing)! });
    await botMoved();
  });

  it('plays on once a page that changed seat ends a playback newer than the table the host waits on (#2183)', async () => {
    const { page, last, take, shout, botMoved } = await battle();
    const frame = pagePlayback();
    await take();
    frame.shown(last(), 2, true);
    await shout(2);
    const newer = last().eventsId;
    expect(frame.shown(last(), 2, true)).toBeUndefined();
    await page.receive({ type: 'seat', seat: 2, mode: 'seated' });
    await page.receive({ type: 'playback', holding: false, eventsId: frame.ended(newer) });
    await botMoved();
  });

  it('stops waiting for a page that never answers, and says so', async () => {
    const { watched, moves, take, botMoved } = await battle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await take();
      expect(moves()).toBe(1);
      vi.advanceTimersByTime(3 * 60_000 + 10_000);
    } finally {
      vi.useRealTimers();
    }
    await botMoved();
    expect(watched.some((message) => message.type === 'table' && message.notice?.includes("Seat 1's page did not say its playback ended within 190 seconds, so the bots play on."))).toBe(true);
  });
});

// Seat 1 takes a stone whenever it likes, and seat 2's bot says how many stones it sees once; its bot's search waits for the gate file to exist.
const gatedSource = (gate: string) => `import { existsSync } from 'node:fs';
import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';
const schema = defineSchema({ stones: value<number>(), said: value<number | null>() });
const rules = rulesFor(schema);
export const game = rules.game({
  name: 'Gated',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, said: null }),
  moves: {
    take: rules.move({ label: 'Take', who: () => 1 }).apply(({ draft }) => {
      draft.stones -= 1;
    }),
    say: rules
      .move({ label: 'Say', who: (state) => (state.said === null ? 2 : []) })
      .number('n', () => ({ min: 0, max: 15 }))
      .apply(({ draft, picks }) => {
        draft.said = picks.n;
      }),
  },
  bot: {
    fill: (view) => {
      while (!existsSync(${JSON.stringify(gate)}));
      return view;
    },
    candidates: (state) => [{ move: 'say', picks: { n: state.stones } }],
    score: () => 0.5,
  },
});
`;

describe("boardsmith dev's table while a bot searches", () => {
  async function gated(source = gatedSource) {
    const cwd = steppedProject();
    const gate = join(cwd, 'gate');
    const rules = join(cwd, 'src', 'rules', 'index.ts');
    writeFileSync(rules, source(gate));
    const host = await startSteppedDevHost({ cwd, rulesPath: join(cwd, 'src', 'rules'), seats: 2, seed: 'test', carryStore: null, bots: [2], palette: [] });
    hosts.push(host);
    const { told, page: listener, tableWhere } = listening();
    const page = await host.join(listener);
    await page.receive({ type: 'seat', seat: 1, mode: 'seated' });
    const botSaid = () => tableWhere((table) => table.moves.some((step) => 'move' in step && step.move === 'say'));
    return { host, told, page, tableWhere, botSaid, rules, open: () => writeFileSync(gate, '') };
  }

  it("answers the seats while the bot searches, and searches again when a seat's move makes the answer stale", async () => {
    const { told, page, botSaid, open } = await gated();
    const step = told.filter((message) => message.type === 'table').at(-1)!.frames[1]!.view.offers!.step;
    await page.receive({ type: 'request', requestId: 'r1', seat: 1, op: 'play', payload: { move: 'take', picks: {}, step } });
    expect(told.find((message) => message.type === 'answer')).toMatchObject({ result: { ok: true } });
    open();
    expect((await botSaid()).frames[1]!.view.data).toEqual({ stones: 14, said: 14 });
  });

  it('reloads saved rules without waiting for the old rules\' search', async () => {
    const { host, told, botSaid, rules, open } = await gated();
    await host.reload(rules);
    expect(told.at(-1)).toMatchObject({ type: 'table', notice: 'Reloaded the rules after src/rules/index.ts changed, and replayed the moves.' });
    open();
    expect((await botSaid()).frames[1]!.view.data).toEqual({ stones: 15, said: 15 });
  });

  it("tells the pages when the rules throw at the bot's move", async () => {
    const { tableWhere, open } = await gated((gate) => gatedSource(gate).replace('draft.said = picks.n;', "throw new Error('the say is broken');"));
    open();
    await tableWhere((table) => table.notice === 'The rules threw: the say is broken');
  });
});
