// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { readFromPage, type FromPage, type SoloRun } from '../../ui/host/format.js';
import { defineUi } from '../../ui/define-ui.js';
import { fakeViewport } from '../../ui/composables/fake-viewport.test-helper.js';
import type { GameRules } from '../index.js';
import { battled, race } from '../solo-games.test-helper.js';
import { createSoloRun } from '../solo.js';
import { pageWorkers } from './page-workers.test-helper.js';
import { useSeat } from './seat.js';
import { mountSolo } from './solo-page.js';
import { serveSolo, type FromSolo, type ToSolo } from './solo-worker.js';

class StillResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}
let viewport: ReturnType<typeof fakeViewport>;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', StillResizeObserver);
  viewport = fakeViewport({ width: 1440, height: 900 });
});
afterEach(() => {
  viewport.restore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Told<T extends FromPage['type']> = Extract<FromPage, { type: T }>;

// The host that frames the page: it hears what the page posts as a host reads it, and answers from another origin.
async function framedSolo(game: GameRules<unknown> = race as never, options: { readonly ui?: object } = {}) {
  document.body.innerHTML = '<div id="app"></div>';
  const host = { postMessage: vi.fn() };
  vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
  const workers = pageWorkers<ToSolo, FromSolo>((port) => serveSolo(game, port));
  mountSolo('#app', { seats: game.players.min, ...options }, workers.start);
  const settled = async () => {
    // A step's answer may lead the page to ask for the next, so both queues are emptied until neither has more.
    for (let posts = -1; posts !== host.postMessage.mock.calls.length; ) {
      posts = host.postMessage.mock.calls.length;
      await workers.idle();
      await flushPromises();
    }
  };
  const fromHost = (data: object) => {
    window.dispatchEvent(new MessageEvent('message', { data: { boardsmith: 1, ...data }, source: host as unknown as Window, origin: 'https://site.example' }));
    return settled();
  };
  const told = () => host.postMessage.mock.calls.map(([data]) => readFromPage(data)!);
  const toldOf = <T extends FromPage['type']>(type: T) => told().filter((message): message is Told<T> => message.type === type);
  const page = document.querySelector('#app')!;
  const button = (label: string) => [...page.querySelectorAll('button')].find((one) => one.textContent!.trim() === label);
  const press = (label: string) => {
    const found = button(label);
    if (found === undefined) throw new Error(`The page shows no ${label} button, but: ${page.textContent}`);
    found.click();
    return settled();
  };
  return { workers, fromHost, told, toldOf, page, button, press, settled };
}
type Page = Awaited<ReturnType<typeof framedSolo>>;

// Whole turns of the player's until the game ends.
async function playOut(page: Page): Promise<void> {
  while (page.toldOf('solo_over').length === 0) {
    await page.press('Add one');
    await page.press('Done');
  }
}
const finished = async (seed: string): Promise<Told<'solo_over'>> => {
  const page = await framedSolo();
  await page.fromHost({ type: 'solo_start', seed });
  await playOut(page);
  return page.toldOf('solo_over')[0]!;
};

describe('a solo page', () => {
  it('says only that it is ready until its host starts a run, then shows the player in seat 1 and names the bots', async () => {
    const page = await framedSolo();
    expect(page.told()).toEqual([{ type: 'ready' }]);
    expect(page.workers.started()).toBe(0);
    await page.fromHost({ type: 'solo_start', seed: 'first' });
    expect(page.button('Add one')).toBeDefined();
    expect(page.page.textContent).toContain('Seat 2 (bot)');
    // Nothing is done yet, so there is nothing to keep.
    expect(page.toldOf('solo_progress')).toEqual([]);
  });

  it('hands the board the events of the setup as the run starts, and none when a run is gone on with (#2265)', async () => {
    const dealt = { ...race, after: (draft: { readonly total: number }, { emit }: { emit(event: object): void }) => (draft.total === 0 ? emit({ type: 'rolled', by: 0 }) : undefined) } as unknown as GameRules<unknown>;
    const heard: unknown[] = [];
    const Board = defineComponent({
      setup() {
        useSeat().onEvent((event) => heard.push(event));
        return () => h('p', 'The board');
      },
    });
    const ui = { default: defineUi({ board: Board }) };
    const page = await framedSolo(dealt, { ui });
    await page.fromHost({ type: 'solo_start', seed: 'first' });
    expect(heard).toEqual([{ type: 'rolled', by: 0 }]);
    await page.press('Add one');
    const { seed, moves } = page.toldOf('solo_progress').at(-1)!;
    const again = await framedSolo(dealt, { ui });
    await again.fromHost({ type: 'solo_start', seed, moves });
    expect(heard).toHaveLength(1);
  });

  it('gives the host the whole run after each move, the bot’s and the undo included', async () => {
    const page = await framedSolo();
    await page.fromHost({ type: 'solo_start', seed: 'kept' });
    await page.press('Add one');
    await page.press('Undo');
    await page.press('Add one');
    await page.press('Done');
    const kept = page.toldOf('solo_progress');
    expect(kept.map(({ moves }) => moves.length)).toEqual(kept.map((_, index) => index + 1));
    expect(kept.every(({ seed }) => seed === 'kept')).toBe(true);
    const { moves } = kept.at(-1)!;
    expect(moves.slice(0, 4)).toEqual([{ seat: 1, move: 'add', picks: {} }, { seat: 1, undo: true }, { seat: 1, move: 'add', picks: {} }, { seat: 1, move: 'done', picks: {} }]);
    expect(moves.at(-1)).toMatchObject({ seat: 2, move: 'done' });
  });

  it('gives the ending, the score, the seed and the move list when the run ends, which replay to the same ending', async () => {
    const page = await framedSolo();
    await page.fromHost({ type: 'solo_start', seed: 'over' });
    await playOut(page);
    const [over] = page.toldOf('solo_over');
    expect(over!.ending.scores![1]).toBeGreaterThanOrEqual(30);
    expect(page.toldOf('solo_progress').at(-1)!.moves).toEqual(over!.moves);
    const run: SoloRun = { seed: over!.seed, moves: over!.moves };
    expect(createSoloRun(race, run).shown().ending).toEqual(over!.ending);
    // The page asks its host for a result card only once it has shown the ending itself.
    expect(page.told().at(-1)).toEqual({ type: 'game_over_shown' });
  });

  it('goes on with a run left before, and tells a finished one’s ending again', async () => {
    const whole = await finished('again');
    const page = await framedSolo();
    await page.fromHost({ type: 'solo_start', seed: 'again', moves: whole.moves.slice(0, 3) });
    await playOut(page);
    expect(page.toldOf('solo_over')).toEqual([whole]);
    const reopened = await framedSolo();
    await reopened.fromHost({ type: 'solo_start', seed: 'again', moves: whole.moves });
    expect(reopened.toldOf('solo_over')).toEqual([whole]);
    expect(reopened.toldOf('solo_progress')).toEqual([]);
  });

  it('makes a seed of its own when given none, a new one each run', async () => {
    const seeds: string[] = [];
    for (let run = 0; run < 2; run += 1) {
      const page = await framedSolo();
      await page.fromHost({ type: 'solo_start' });
      await page.press('Add one');
      seeds.push(page.toldOf('solo_progress')[0]!.seed);
    }
    expect(new Set(seeds).size).toBe(2);
  });

  it('keeps the run it has when its host, answering ready twice, starts it twice', async () => {
    const page = await framedSolo();
    await page.fromHost({ type: 'solo_start', seed: 'once' });
    await page.press('Add one');
    await page.fromHost({ type: 'solo_start', seed: 'once' });
    await page.press('Done');
    expect(page.workers.started()).toBe(1);
    expect(page.toldOf('solo_progress')[1]!.moves).toHaveLength(2);
  });

  it('tells its host why a run cannot be resumed, and takes a new one', async () => {
    const page = await framedSolo();
    await page.fromHost({ type: 'solo_start', seed: 'old', moves: [{ seat: 1, move: 'jump', picks: {} }] });
    expect(page.toldOf('solo_failed')).toEqual([{ type: 'solo_failed', reason: expect.stringMatching(/^This run cannot be resumed: move 1 of it no longer plays in Race\./) }]);
    expect(page.workers.ended).toHaveLength(1);
    await page.fromHost({ type: 'solo_start', seed: 'new' });
    await page.press('Add one');
    expect(page.toldOf('solo_progress')[0]!.seed).toBe('new');
  });

  it('tells its host when the saved run it was sent cannot be read, and takes a new one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = await framedSolo();
    await page.fromHost({ type: 'init' });
    await page.fromHost({ type: 'solo_start', seed: 'torn', moves: [{ seat: 1, move: 'add' }] });
    expect(page.toldOf('solo_failed')).toEqual([{ type: 'solo_failed', reason: expect.stringMatching(/^This run cannot be resumed: the saved copy of it cannot be read\. Start a new run\. \(.*picks/) }]);
    await page.fromHost({ type: 'solo_start', seed: 'new' });
    // A run that goes on is not ended by a message that is not for it.
    await page.fromHost({ type: 'solo_start', seed: '' });
    await page.press('Add one');
    expect(page.toldOf('solo_failed')).toHaveLength(1);
    expect(page.toldOf('solo_progress')[0]!.seed).toBe('new');
  });

  it.each([['text', 'no deck', 'no deck'], ['an error with no words', new Error(), 'the game gave no reason'], ['nothing', undefined, 'the game gave no reason']])('tells its host a run cannot start when the setup throws %s', async (_what, thrown, said) => {
    const setup = () => {
      throw thrown;
    };
    const page = await framedSolo({ ...race, setup } as never);
    await page.fromHost({ type: 'solo_start', seed: 'broken' });
    const [{ reason }] = page.toldOf('solo_failed') as [Told<'solo_failed'>];
    expect(reason).toMatch(/^This run cannot start: /);
    expect(reason).toContain(said);
  });

  it('tells its host when the browser ends the worker, and answers the move it owed as one that did not reach the table', async () => {
    const page = await framedSolo();
    await page.fromHost({ type: 'solo_start', seed: 'lost' });
    const release = page.workers.hold();
    await page.press('Add one');
    page.workers.fail('out of memory');
    release();
    await page.settled();
    expect(page.toldOf('solo_failed')).toEqual([{ type: 'solo_failed', reason: 'This solo run cannot go on: out of memory' }]);
    expect(page.page.querySelector('[role="alert"]')!.textContent).not.toBe('');
  });

  it('passes the bar and the settings its host sends to the page, and passes over a table’s messages', async () => {
    const page = await framedSolo();
    await page.fromHost({ type: 'init', theme: { '--bsg-accent': '#123456' } });
    expect(document.documentElement.style.getPropertyValue('--bsg-accent')).toBe('#123456');
    await page.fromHost({ type: 'solo_start', seed: 'bar' });
    await page.fromHost({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Forged.'], ending: { winners: [1] } });
    expect(page.page.textContent).not.toContain('Forged.');
    await page.fromHost({ type: 'host_chrome', items: ['home'] });
    page.page.querySelector<HTMLElement>('[aria-label="Back to Shufflewick"], [title="Back to Shufflewick"]')!.click();
    await page.settled();
    expect(page.toldOf('host_action')).toEqual([{ type: 'host_action', action: 'home' }]);
  });
});

describe("a solo page's bots", () => {
  it('wait while the board plays a move back, then make one move for each playback', async () => {
    const ends: (() => void)[] = [];
    const board = defineComponent(() => {
      const seat = useSeat();
      seat.onEvent(() => seat.hold('The dice are rolling.', new Promise<void>((resolve) => ends.push(resolve))));
      return () => h('p', 'Board');
    });
    const page = await framedSolo(race as never, { ui: { default: defineUi<typeof race>({ board }) } });
    // The bot rolls as its first move of the turn, so its reply plays back too.
    const rolling = createSoloRun(race, { seed: 'watched', moves: [{ seat: 1, move: 'add', picks: {} }, { seat: 1, move: 'done', picks: {} }] });
    let before = 0;
    while (rolling.step()!.length === 0) before += 1;
    await page.fromHost({ type: 'solo_start', seed: 'watched', moves: [{ seat: 1, move: 'add', picks: {} }, { seat: 1, move: 'done', picks: {} }] });
    const madeBy = () => page.toldOf('solo_progress').length;
    expect(ends).toHaveLength(1);
    expect(madeBy()).toBe(before + 1);
    ends[0]!();
    await page.settled();
    expect(madeBy()).toBeGreaterThan(before + 1);
  });
});

describe("a solo page's board", () => {
  it('that throws while it plays a move back does not stop the bots', async () => {
    const thrown: unknown[] = [];
    const heard = (event: ErrorEvent) => {
      event.preventDefault();
      thrown.push(event.error);
    };
    window.addEventListener('error', heard);
    const board = defineComponent(() => {
      useSeat().onEvent(() => {
        throw new Error('no such piece');
      });
      return () => h('p', 'Board');
    });
    const page = await framedSolo(race as never, { ui: { default: defineUi<typeof race>({ board }) } });
    await page.fromHost({ type: 'solo_start', seed: 'watched', moves: [{ seat: 1, move: 'add', picks: {} }, { seat: 1, move: 'done', picks: {} }] });
    window.removeEventListener('error', heard);
    expect(thrown).toContainEqual(new Error('no such piece'));
    expect(page.toldOf('solo_progress').at(-1)!.moves.at(-1)).toEqual({ seat: 2, move: 'done', picks: {} });
  });
});

describe("a solo run's worker", () => {
  it('makes one bot move for a position, however often the page says it has shown it', () => {
    const told: FromSolo[] = [];
    let tell = (_message: ToSolo) => {};
    serveSolo(race as never, {
      postMessage: (message) => void told.push(message),
      addEventListener: (_type, listener) => {
        tell = (data) => listener(new MessageEvent('message', { data }));
      },
    });
    tell({ type: 'start', seed: 'paced', moves: [{ seat: 1, move: 'add', picks: {} }, { seat: 1, move: 'done', picks: {} }] });
    for (let again = 0; again < 3; again += 1) tell({ type: 'next', position: 1 });
    expect(told.map((message) => message.type === 'shown' && message.run.moves.length)).toEqual([2, 3]);
  });
});

describe("a solo page's time limit", () => {
  it('runs in the page: the idle move is made when it ends, and the next window gets time of its own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const page = await framedSolo(battled);
    await page.fromHost({ type: 'solo_start', seed: 'timed' });
    const readied = () => page.toldOf('solo_progress').at(-1)?.moves.filter((made) => 'move' in made && made.seat === 1 && made.move === 'ready').length ?? 0;
    vi.advanceTimersByTime(20_000);
    // A move in the same window gives it no more time.
    await page.press('Cheer');
    vi.advanceTimersByTime(9_999);
    await page.settled();
    expect(readied()).toBe(0);
    vi.advanceTimersByTime(1);
    await page.settled();
    expect(readied()).toBe(1);
    vi.advanceTimersByTime(29_999);
    await page.settled();
    expect(readied()).toBe(1);
  });
});
