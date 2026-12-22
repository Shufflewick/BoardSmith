// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { checkers } from '../examples/checkers.js';
import { defineSchema, events, rulesFor, value, type GameRules } from '../index.js';
import { mountTutorial } from './tutorial-page.js';

// The platform page that frames the tutorial.
function framedTutorial(game: GameRules<unknown> = checkers as never) {
  const host = { postMessage: vi.fn() };
  vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
  mountTutorial(game);
  const table = document.querySelector('iframe')!.contentWindow!;
  const toTable = vi.spyOn(table, 'postMessage');
  const fromHost = (data: object) => window.dispatchEvent(new MessageEvent('message', { data: { source: 'shufflewick', ...data }, source: host as unknown as Window }));
  const fromTable = (data: object) => window.dispatchEvent(new MessageEvent('message', { data: { source: 'shufflewick-game', ...data }, source: table }));
  const told = () => host.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>);
  const toldTable = () => toTable.mock.calls.map(([message]) => message as Record<string, unknown>);
  return { fromHost, fromTable, told, toldTable, toTable };
}

const adding = rulesFor(defineSchema({ total: value<number>() }), { events: events<{ type: 'added'; amount: number }>() });
const counting = adding.game({
  name: 'Counting',
  players: { min: 1, max: 1 },
  setup: () => ({ total: 0 }),
  moves: {
    add: adding
      .move({ label: 'Add', who: () => 1 })
      .choose('amount', () => [1, 2])
      .apply(({ draft, picks, emit }) => {
        draft.total += picks.amount;
        emit({ type: 'added', amount: picks.amount });
      }),
  },
  tutorial: {
    learner: 1,
    lessons: [
      { id: 'two', title: 'Adding two', steps: [{ move: 'add', picks: { amount: 2 }, text: 'Add two.' }] },
      { id: 'ten', title: 'Reaching ten', setup: () => ({ total: 9 }), goal: { text: 'Reach ten.', outcome: (state) => (state.total === 10 ? { passed: 'Ten.' } : state.total > 10 ? { failed: 'Past ten. Retry and add one.' } : null) } },
    ],
  },
});

describe("the rules' events on a tutorial page", () => {
  it("sends the table page a played step's events with the view it led to, and only then", () => {
    const page = framedTutorial(counting as never);
    page.fromTable({ type: 'game_ready', hostBar: true });
    page.fromTable({ type: 'server_request', requestId: 'r1', op: 'play', payload: { move: 'add', picks: { amount: 2 }, step: 0 } });
    expect(page.toldTable().filter(({ type }) => type !== 'init' && type !== 'roster' && type !== 'host_chrome')).toEqual([
      expect.not.objectContaining({ events: expect.anything() }),
      expect.objectContaining({ type: 'game_state', events: [{ type: 'added', amount: 2 }] }),
      { source: 'shufflewick', type: 'server_response', requestId: 'r1', result: { ok: true } },
    ]);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  history.replaceState(null, '', location.pathname);
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("the tutorial's players", () => {
  it('tells the table page each seat of the tutorial and that it shows the learner', () => {
    const page = framedTutorial();
    page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable()).toContainEqual({ source: 'shufflewick', type: 'roster', viewer: 1, players: [{ seat: 1, name: 'Seat 1' }, { seat: 2, name: 'Seat 2' }] });
  });
});

describe("the host's theme on a tutorial page", () => {
  it('passes the theme and scheme the host sends on to the table page, before or after it is ready', () => {
    const page = framedTutorial();
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'dark' });
    page.fromTable({ type: 'game_ready', hostBar: true });
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#abcdef' }, scheme: 'light' });
    expect(page.toldTable().filter(({ type }) => type === 'init')).toEqual([
      { source: 'shufflewick', type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'dark' },
      { source: 'shufflewick', type: 'init', theme: { '--bsg-accent': '#abcdef' }, scheme: 'light' },
    ]);
  });
});

describe("the host's settings on a tutorial page", () => {
  it('keeps each setting the host sent when a later init leaves it out, and passes the Action Panel setting on', () => {
    const page = framedTutorial();
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'dark', actionPanel: 'open' });
    page.fromHost({ type: 'init', scheme: 'light' });
    page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable().filter(({ type }) => type === 'init')).toEqual([
      { source: 'shufflewick', type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'light', actionPanel: 'open' },
    ]);
  });

  it('ignores a malformed init and says why, keeping the settings it had', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = framedTutorial();
    page.fromHost({ type: 'init', scheme: 'dark' });
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#abcdef' }, scheme: 'sepia' });
    page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable().filter(({ type }) => type === 'init')).toEqual([{ source: 'shufflewick', type: 'init', scheme: 'dark' }]);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('scheme must be'));
  });
});

describe("the host's bar on a tutorial page", () => {
  it('tells the host it draws the bar, and draws the items the host offers in its own top bar', async () => {
    const page = framedTutorial();
    expect(page.told()).toContainEqual({ source: 'shufflewick-game', type: 'game_ready', hostBar: true });
    expect(document.querySelector('nav[aria-label="Shufflewick"]')).toBeNull();

    page.fromHost({ type: 'host_chrome', items: ['home', 'leave'] });
    await nextTick();
    const bar = document.querySelector('header[aria-label="Tutorial"] nav[aria-label="Shufflewick"]')!;
    expect([...bar.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Back to Shufflewick', 'Leave table']);
    bar.querySelector<HTMLButtonElement>('button[aria-label="Leave table"]')!.click();
    expect(page.told().at(-1)).toEqual({ source: 'shufflewick-game', type: 'host_action', action: 'leave' });
  });

  it("gives the table page it frames an empty bar, so the learner sees the host's items once and the table keeps no corner for them", async () => {
    const page = framedTutorial();
    page.fromTable({ type: 'game_ready', hostBar: true });
    page.fromHost({ type: 'host_chrome', items: ['home'] });
    await nextTick();
    expect(page.toldTable().filter(({ type }) => type === 'host_chrome')).toEqual([{ source: 'shufflewick', type: 'host_chrome', items: [] }]);
  });

  it('keeps the bar it had and says why when a host_chrome message is malformed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = framedTutorial();
    page.fromHost({ type: 'host_chrome', items: ['home'] });
    page.fromHost({ type: 'host_chrome', items: 'everything' });
    await nextTick();
    expect([...document.querySelectorAll('nav button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Back to Shufflewick']);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
  });
});

const lessonPicker = () => document.querySelector<HTMLSelectElement>('select[aria-label="Lesson"]')!;
const barText = () => document.querySelector('.bs-tutorial-bar__text')!.textContent;
const lastTotal = (page: ReturnType<typeof framedTutorial>) => (page.toldTable().filter(({ type }) => type === 'game_state').at(-1)!.view as { data: { total: number } }).data.total;
const play = (page: ReturnType<typeof framedTutorial>, amount: number, step: number) => page.fromTable({ type: 'server_request', requestId: `r${amount}`, op: 'play', payload: { move: 'add', picks: { amount }, step } });

describe("a tutorial's lessons", () => {
  it('offers every lesson by title and starts the one the learner chooses, putting its id in the address to link to', () => {
    const page = framedTutorial(counting as never);
    page.fromTable({ type: 'game_ready', hostBar: true });
    expect([...lessonPicker().options].map(({ value, textContent }) => [value, textContent])).toEqual([['two', 'Adding two'], ['ten', 'Reaching ten']]);
    expect(barText()).toBe('Add two.');
    lessonPicker().value = 'ten';
    lessonPicker().dispatchEvent(new Event('change'));
    expect(barText()).toBe('Reach ten.');
    expect(lastTotal(page)).toBe(9);
    expect(new URLSearchParams(location.search).get('lesson')).toBe('ten');
  });

  it('starts the lesson a link names', () => {
    history.replaceState(null, '', '?lesson=ten');
    framedTutorial(counting as never);
    expect(lessonPicker().value).toBe('ten');
    expect(barText()).toBe('Reach ten.');
  });

  it('says so when a link names a lesson the tutorial lacks, and starts the first', () => {
    history.replaceState(null, '', '?lesson=chess');
    framedTutorial(counting as never);
    expect(lessonPicker().value).toBe('two');
    expect(barText()).toBe('There is no lesson "chess" in this tutorial, so it starts with the first. Add two.');
  });

  it('retries a failed lesson from its start', () => {
    history.replaceState(null, '', '?lesson=ten');
    const page = framedTutorial(counting as never);
    page.fromTable({ type: 'game_ready', hostBar: true });
    play(page, 2, 0);
    expect(barText()).toBe('Past ten. Retry and add one.');
    document.querySelector<HTMLButtonElement>('.bs-tutorial-bar button')!.click();
    expect(barText()).toBe('Reach ten.');
    expect(lastTotal(page)).toBe(9);
  });

  it('tells the host game_over_shown once every lesson is passed, in any order, and only then', () => {
    history.replaceState(null, '', '?lesson=ten');
    const page = framedTutorial(counting as never);
    page.fromTable({ type: 'game_ready', hostBar: true });
    const over = () => page.told().filter(({ type }) => type === 'game_over_shown').length;
    play(page, 1, 0);
    expect(barText()).toBe('Ten.');
    expect(over()).toBe(0);
    lessonPicker().value = 'two';
    lessonPicker().dispatchEvent(new Event('change'));
    play(page, 2, 0);
    expect(barText()).toBe('Lesson complete.');
    expect(over()).toBe(1);
    document.querySelector<HTMLButtonElement>('.bs-tutorial-bar button')!.click();
    play(page, 2, 0);
    expect(over()).toBe(1);
  });
});
