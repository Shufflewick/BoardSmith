// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { checkers } from '../examples/checkers.js';
import { defineSchema, events, rulesFor, value, type GameRules } from '../index.js';
import { mountTutorial, type LessonWorker } from './tutorial-page.js';
import { serveLesson, type FromLesson, type ToLesson } from './tutorial-worker.js';

type Listener<M> = (event: MessageEvent<M>) => void;

// Each lesson's worker, run beside the page as a browser runs it: what crosses is copied, and arrives only after the call that sent it returns.
function lessonWorkers(game: GameRules<unknown>) {
  let queue = Promise.resolve();
  const later = (deliver: () => void) => {
    queue = queue.then(deliver);
  };
  const cross = <M>(listeners: readonly Listener<M>[], message: M, open: () => boolean) => () => {
    if (open()) for (const listener of listeners) listener(new MessageEvent('message', { data: structuredClone(message) }));
  };
  const holds: ((held: (() => void)[] | null) => (() => void)[]) [] = [];
  const ended: LessonWorker[] = [];
  let failLatest = (_message: string) => {};
  const start = (): LessonWorker => {
    let running = true;
    const errors: ((event: ErrorEvent) => void)[] = [];
    failLatest = (message) => errors.forEach((listener) => listener(new ErrorEvent('error', { message })));
    let held: (() => void)[] | null = null;
    holds.push((next) => {
      const was = held ?? [];
      held = next;
      return was;
    });
    const toPage: Listener<FromLesson>[] = [];
    const toWorker: Listener<ToLesson>[] = [];
    serveLesson(game, {
      postMessage: (message) => {
        const deliver = cross(toPage, message, () => running);
        if (held === null) later(deliver);
        else held.push(deliver);
      },
      addEventListener: (_type, listener) => void toWorker.push(listener),
    });
    const worker: LessonWorker = {
      postMessage: (message) => later(cross(toWorker, message, () => running)),
      addEventListener: ((type: string, listener: Listener<FromLesson> & ((event: ErrorEvent) => void)) => void (type === 'message' ? toPage.push(listener) : errors.push(listener))) as LessonWorker['addEventListener'],
      terminate: () => {
        running = false;
        ended.push(worker);
      },
    };
    return worker;
  };
  return {
    start,
    ended,
    // Settles once nothing sent either way is still to arrive.
    idle: async () => {
      for (let at = queue; ; at = queue) {
        await at;
        if (at === queue) return;
      }
    },
    // The latest worker fails outside any request, as one the browser ends for running out of memory does.
    fail: (message: string) => failLatest(message),
    // What the workers started so far send waits until the release this returns, as a bot still searching would.
    hold: () => {
      const holding = [...holds];
      for (const hold of holding) hold([]);
      return () => holding.forEach((hold) => hold(null).forEach(later));
    },
  };
}

// The platform page that frames the tutorial, and the table pages it frames: a new lesson run loads a fresh one.
async function framedTutorial(game: GameRules<unknown> = checkers as never) {
  const host = { postMessage: vi.fn() };
  vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
  const workers = lessonWorkers(game);
  mountTutorial(game, workers.start);
  const toTable = vi.fn();
  const table = () => {
    const current = document.querySelector('iframe')!.contentWindow!;
    if (!vi.isMockFunction(current.postMessage)) vi.spyOn(current, 'postMessage').mockImplementation(toTable);
    return current;
  };
  table();
  const fromHost = (data: object) => window.dispatchEvent(new MessageEvent('message', { data: { source: 'shufflewick', ...data }, source: host as unknown as Window }));
  const fromTable = (data: object, source: Window = table()) => {
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'shufflewick-game', ...data }, source }));
    return workers.idle();
  };
  const told = () => host.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>);
  const toldTable = () => toTable.mock.calls.map(([message]) => message as Record<string, unknown>);
  await workers.idle();
  return { fromHost, fromTable, told, toldTable, workers, idle: workers.idle };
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
  it("sends the table page a played step's events with the view it led to, and only then", async () => {
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    await page.fromTable({ type: 'server_request', requestId: 'r1', op: 'play', payload: { move: 'add', picks: { amount: 2 }, step: 0 } });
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
  it('tells the table page each seat of the tutorial and that it shows the learner', async () => {
    const page = await framedTutorial();
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable()).toContainEqual({ source: 'shufflewick', type: 'roster', viewer: 1, players: [{ seat: 1, name: 'Seat 1' }, { seat: 2, name: 'Seat 2' }] });
  });
});

describe("the game's first-turn tip on a tutorial page", () => {
  it('tells the table page to show no first-turn tip, even when the host asks for it', async () => {
    const page = await framedTutorial();
    page.fromHost({ type: 'init', firstTurnTip: true });
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable().filter(({ type }) => type === 'init')).toEqual([{ source: 'shufflewick', type: 'init', firstTurnTip: false }]);
  });
});

describe("the host's theme on a tutorial page", () => {
  it('passes the theme and scheme the host sends on to the table page, before or after it is ready', async () => {
    const page = await framedTutorial();
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'dark' });
    await page.fromTable({ type: 'game_ready', hostBar: true });
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#abcdef' }, scheme: 'light' });
    expect(page.toldTable().filter(({ type }) => type === 'init')).toEqual([
      { source: 'shufflewick', type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'dark', firstTurnTip: false },
      { source: 'shufflewick', type: 'init', theme: { '--bsg-accent': '#abcdef' }, scheme: 'light', firstTurnTip: false },
    ]);
  });
});

describe("the host's settings on a tutorial page", () => {
  it('keeps each setting the host sent when a later init leaves it out, and passes the Action Panel setting on', async () => {
    const page = await framedTutorial();
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'dark', actionPanel: 'open' });
    page.fromHost({ type: 'init', scheme: 'light' });
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable().filter(({ type }) => type === 'init')).toEqual([
      { source: 'shufflewick', type: 'init', theme: { '--bsg-accent': '#123456' }, scheme: 'light', actionPanel: 'open', firstTurnTip: false },
    ]);
  });

  it('ignores a malformed init and says why, keeping the settings it had', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = await framedTutorial();
    page.fromHost({ type: 'init', scheme: 'dark' });
    page.fromHost({ type: 'init', theme: { '--bsg-accent': '#abcdef' }, scheme: 'sepia' });
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable().filter(({ type }) => type === 'init')).toEqual([{ source: 'shufflewick', type: 'init', scheme: 'dark', firstTurnTip: false }]);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('scheme must be'));
  });
});

describe("the host's bar on a tutorial page", () => {
  it('tells the host it draws the bar, and draws the items the host offers in its own top bar', async () => {
    const page = await framedTutorial();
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
    const page = await framedTutorial();
    await page.fromTable({ type: 'game_ready', hostBar: true });
    page.fromHost({ type: 'host_chrome', items: ['home'] });
    await nextTick();
    expect(page.toldTable().filter(({ type }) => type === 'host_chrome')).toEqual([{ source: 'shufflewick', type: 'host_chrome', items: [] }]);
  });

  it('keeps the bar it had and says why when a host_chrome message is malformed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = await framedTutorial();
    page.fromHost({ type: 'host_chrome', items: ['home'] });
    page.fromHost({ type: 'host_chrome', items: 'everything' });
    await nextTick();
    expect([...document.querySelectorAll('nav button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Back to Shufflewick']);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
  });
});

type Page = Awaited<ReturnType<typeof framedTutorial>>;
const lessonPicker = () => document.querySelector<HTMLSelectElement>('select[aria-label="Lesson"]')!;
const barText = () => document.querySelector('.bs-tutorial-bar__text')!.textContent;
const notice = () => document.querySelector('.bs-tutorial-bar__notice')!.textContent;
const lastTotal = (page: Page) => (page.toldTable().filter(({ type }) => type === 'game_state').at(-1)!.view as { data: { total: number } }).data.total;
const request = (page: Page, amount: number, step: number) => page.fromTable({ type: 'server_request', requestId: `r${amount}`, op: 'play', payload: { move: 'add', picks: { amount }, step } });
const lastEventsId = (page: Page) => page.toldTable().filter(({ type, eventsId }) => type === 'game_state' && eventsId !== undefined).at(-1)?.eventsId;
// The table page tells its playback of the latest events ended, as one whose board plays nothing back does at once.
const playedBack = (page: Page) => page.fromTable({ type: 'playback', holding: false, playing: false, eventsId: lastEventsId(page) });
const play = async (page: Page, amount: number, step: number) => {
  await request(page, amount, step);
  return playedBack(page);
};
const lastAnswer = (page: Page) => page.toldTable().filter(({ type }) => type === 'server_response').at(-1)!.result;
// A new run loads a fresh table page, which says it is ready again.
const choose = async (page: Page, id: string) => {
  lessonPicker().value = id;
  lessonPicker().dispatchEvent(new Event('change'));
  await page.idle();
  return page.fromTable({ type: 'game_ready', hostBar: true });
};
const retry = async (page: Page) => {
  document.querySelector<HTMLButtonElement>('.bs-tutorial-bar button')!.click();
  await page.idle();
  return page.fromTable({ type: 'game_ready', hostBar: true });
};

describe("a tutorial's lessons", () => {
  it('offers every lesson by title and starts the one the learner chooses, putting its id in the address to link to', async () => {
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect([...lessonPicker().options].map(({ value, textContent }) => [value, textContent])).toEqual([['two', 'Adding two'], ['ten', 'Reaching ten']]);
    expect(barText()).toBe('Add two.');
    await choose(page, 'ten');
    expect(barText()).toBe('Reach ten.');
    expect(lastTotal(page)).toBe(9);
    expect(new URLSearchParams(location.search).get('lesson')).toBe('ten');
  });

  it('starts each run on a fresh table page, so nothing the learner had begun or been told carries into it', async () => {
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    const replaced = document.querySelector('iframe')!;
    const sent = page.toldTable().length;
    lessonPicker().value = 'ten';
    lessonPicker().dispatchEvent(new Event('change'));
    await page.idle();
    expect([...document.querySelectorAll('iframe')].map((frame) => [frame === replaced, frame.getAttribute('src')])).toEqual([[false, './index.html']]);
    expect(page.toldTable()).toHaveLength(sent);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.toldTable().slice(sent).map(({ type }) => type)).toEqual(['init', 'host_chrome', 'roster', 'game_state']);
  });

  it('hears nothing more from the table page a Retry replaced, even one still loading, so the fresh table opens with no move made', async () => {
    const page = await framedTutorial(counting as never);
    const replaced = document.querySelector('iframe')!.contentWindow!;
    document.querySelector<HTMLButtonElement>('.bs-tutorial-bar button')!.click();
    await page.idle();
    await page.fromTable({ type: 'game_ready', hostBar: true }, replaced);
    await page.fromTable({ type: 'server_request', requestId: 'r2', op: 'play', payload: { move: 'add', picks: { amount: 2 }, step: 0 } }, replaced);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(answers(page)).toEqual([]);
    expect(lastTotal(page)).toBe(0);
    expect(barText()).toBe('Add two.');
  });

  it('starts the lesson a link names', async () => {
    history.replaceState(null, '', '?lesson=ten');
    await framedTutorial(counting as never);
    expect(lessonPicker().value).toBe('ten');
    expect(barText()).toBe('Reach ten.');
  });

  it('says so apart from the step when a link names a lesson the tutorial lacks, starts the first, and stops saying it once the learner moves', async () => {
    history.replaceState(null, '', '?lesson=chess');
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(lessonPicker().value).toBe('two');
    expect(barText()).toBe('Add two.');
    expect(notice()).toBe('There is no lesson "chess" in this tutorial, so it starts with the first.');
    await play(page, 2, 0);
    expect(notice()).toBe('');
  });

  it('retries a failed lesson from its start', async () => {
    history.replaceState(null, '', '?lesson=ten');
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    await play(page, 2, 0);
    expect(barText()).toBe('Past ten. Retry and add one.');
    await retry(page);
    expect(barText()).toBe('Reach ten.');
    expect(lastTotal(page)).toBe(9);
  });

  it('tells the host game_over_shown once every lesson is passed, in any order, and only then', async () => {
    history.replaceState(null, '', '?lesson=ten');
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    const over = () => page.told().filter(({ type }) => type === 'game_over_shown').length;
    await play(page, 1, 0);
    expect(barText()).toBe('Ten.');
    expect(over()).toBe(0);
    await choose(page, 'two');
    await play(page, 2, 0);
    expect(barText()).toBe('Lesson complete.');
    expect(over()).toBe(1);
    await retry(page);
    await play(page, 2, 0);
    expect(over()).toBe(1);
  });
});

describe("a lesson's result while the table page plays the move back", () => {
  it("keeps the bar's step and the host's game_over_shown until the table page says its playback of that move has ended", async () => {
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    const over = () => page.told().filter(({ type }) => type === 'game_over_shown').length;
    await choose(page, 'ten');
    await play(page, 1, 0);
    await choose(page, 'two');
    await request(page, 2, 0);
    const eventsId = lastEventsId(page);
    await page.fromTable({ type: 'playback', holding: true, playing: true, eventsId });
    await page.fromTable({ type: 'playback', holding: false, playing: true, eventsId });
    await page.fromTable({ type: 'playback', holding: false, playing: false, eventsId: -1 });
    expect([barText(), over()]).toEqual(['Add two.', 0]);
    await page.fromTable({ type: 'playback', holding: false, playing: false, eventsId });
    expect([barText(), over()]).toEqual(['Lesson complete.', 1]);
  });

  it('shows the step it holds once a reloaded table page asks again, since that page plays nothing back', async () => {
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    await request(page, 2, 0);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(barText()).toBe('Lesson complete.');
  });

  it('keeps showing the bot thinking, never the step already taken, until the playback of its move ends', async () => {
    const page = await framedTutorial(race as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    await request(page, 1, 0);
    expect([lastAnswer(page), barText()]).toEqual([{ ok: true }, 'The bot is thinking…']);
    await playedBack(page);
    expect(barText()).toBe('Reach six.');
  });

  it('counts a lesson passed while its move still plays back when the learner retries, telling the host once the fresh run shows', async () => {
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    const over = () => page.told().filter(({ type }) => type === 'game_over_shown').length;
    await choose(page, 'ten');
    await play(page, 1, 0);
    await choose(page, 'two');
    await request(page, 2, 0);
    const eventsId = lastEventsId(page);
    await retry(page);
    expect([barText(), over()]).toEqual(['Add two.', 1]);
    await page.fromTable({ type: 'playback', holding: false, playing: false, eventsId });
    expect(over()).toBe(1);
  });
});

const breaking = adding.game({
  name: 'Breaking',
  players: { min: 1, max: 1 },
  setup: () => ({ total: 0 }),
  moves: { add: counting.moves.add },
  tutorial: {
    learner: 1,
    lessons: [
      { id: 'fine', title: 'Fine', steps: [{ move: 'add', picks: { amount: 1 }, text: 'Add one.' }] },
      { id: 'goal', title: 'Goal', goal: { text: 'Add.', outcome: (state) => { if (state.total > 0) throw new Error('No goal past nothing.'); return null; } } },
      { id: 'setup', title: 'Setup', setup: () => { throw new Error('No board.'); }, goal: { text: 'Add.', outcome: () => null } },
    ],
  },
});

describe('a lesson that cannot go on', () => {
  it('refuses the move that broke it, saying why in the bar, with the board as it was', async () => {
    history.replaceState(null, '', '?lesson=goal');
    const page = await framedTutorial(breaking as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    await play(page, 1, 0);
    expect(lastAnswer(page)).toEqual({ ok: false, reason: expect.stringContaining('This lesson cannot go on: ') });
    expect(notice()).toContain('No goal past nothing.');
    expect(lastTotal(page)).toBe(0);
  });

  it('says why a linked lesson cannot start, and still lets the learner choose another', async () => {
    history.replaceState(null, '', '?lesson=setup');
    const page = await framedTutorial(breaking as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    expect(page.told()).toContainEqual({ source: 'shufflewick-game', type: 'game_ready', hostBar: true });
    expect(notice()).toContain('No board.');
    await play(page, 1, 0);
    expect(lastAnswer(page)).toEqual({ ok: false, reason: expect.stringContaining('No board.') });
    await choose(page, 'fine');
    expect(barText()).toBe('Add one.');
    expect(notice()).toBe('');
  });

  it('keeps the lesson it was playing when the one chosen cannot start', async () => {
    const page = await framedTutorial(breaking as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    lessonPicker().value = 'setup';
    lessonPicker().dispatchEvent(new Event('change'));
    await page.idle();
    expect(lessonPicker().value).toBe('fine');
    expect(barText()).toBe('Add one.');
    expect(notice()).toContain('No board.');
    await play(page, 1, 0);
    expect(page.told().filter(({ type }) => type === 'game_over_shown')).toHaveLength(0);
    expect(barText()).toBe('Lesson complete.');
  });
});

const racing = rulesFor(defineSchema({ total: value<number>(), turn: value<number>() }), { events: events<{ type: 'added'; amount: number }>() });
// Whoever adds the last of six wins: the bot takes the most it can.
const race = racing.game({
  name: 'Racing',
  players: { min: 2, max: 2 },
  setup: () => ({ total: 0, turn: 1 }),
  moves: {
    add: racing
      .move({ label: 'Add', who: (state) => (state.total < 6 ? state.turn : []) })
      .choose('amount', ({ state }) => [1, 2, 3].filter((amount) => state.total + amount <= 6))
      .apply(({ draft, picks, emit }) => {
        draft.total += picks.amount;
        draft.turn = 3 - draft.turn;
        emit({ type: 'added', amount: picks.amount });
      }),
  },
  bot: { fill: (view) => view, score: (state, seat) => (state.total === 6 ? (state.turn === seat ? 0 : 1) : 0.5), candidates: (state) => [{ move: 'add', picks: { amount: Math.min(3, 6 - state.total) } }] },
  tutorial: {
    learner: 1,
    lessons: [{ id: 'race', title: 'Race to six', bot: 'easy', goal: { text: 'Reach six.', outcome: (state) => (state.total < 6 ? null : state.turn === 2 ? { passed: 'You reached six.' } : { failed: 'The bot reached six.' }) } }],
  },
});
const answers = (page: Page) => page.toldTable().filter(({ type }) => type === 'server_response').map(({ requestId, result }) => ({ requestId, result }));

describe('a lesson whose bot is still searching', () => {
  it('says the bot is thinking and takes no move or Undo from the learner until the bot has moved', async () => {
    const page = await framedTutorial(race as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    const release = page.workers.hold();
    await play(page, 1, 0);
    expect(barText()).toBe('The bot is thinking…');
    await page.fromTable({ type: 'server_request', requestId: 'u1', op: 'undo', payload: { step: 1 } });
    await page.fromTable({ type: 'server_request', requestId: 'p1', op: 'nextPick', payload: { move: 'add', picks: {} } });
    await play(page, 2, 1);
    expect(answers(page)).toEqual([
      { requestId: 'u1', result: { ok: false, reason: 'Wait until the bot has moved.' } },
      { requestId: 'p1', result: { ok: false, reason: 'Wait until the bot has moved.' } },
      { requestId: 'r2', result: { ok: false, reason: 'Wait until the bot has moved.' } },
    ]);
    release();
    await page.idle();
    await playedBack(page);
    expect(answers(page).at(-1)).toEqual({ requestId: 'r1', result: { ok: true } });
    expect(lastTotal(page)).toBe(4);
    expect(barText()).toBe('Reach six.');
  });

  it('retries while the bot searches, ending the old run so the table never hears its answer', async () => {
    const page = await framedTutorial(race as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    const release = page.workers.hold();
    await play(page, 1, 0);
    await retry(page);
    release();
    await page.idle();
    expect(page.workers.ended).toHaveLength(1);
    expect(answers(page)).toEqual([]);
    expect(lastTotal(page)).toBe(0);
    expect(barText()).toBe('Reach six.');
  });
});

describe('a lesson run that ends or changes while it is busy', () => {
  it('retries the lesson the list names when the learner presses Retry before the lesson they chose has started', async () => {
    const page = await framedTutorial(counting as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    lessonPicker().value = 'ten';
    lessonPicker().dispatchEvent(new Event('change'));
    const release = page.workers.hold();
    await retry(page);
    release();
    await page.idle();
    expect(lessonPicker().value).toBe('ten');
    expect(barText()).toBe('Reach ten.');
    expect(lastTotal(page)).toBe(9);
  });

  it('answers the move a failed worker owed as unreachable, stops saying the bot is thinking, and lets the learner retry', async () => {
    const page = await framedTutorial(race as never);
    await page.fromTable({ type: 'game_ready', hostBar: true });
    page.workers.hold();
    await play(page, 1, 0);
    page.workers.fail('Out of memory.');
    await page.idle();
    expect(page.toldTable().filter(({ type }) => type === 'server_unreachable')).toEqual([{ source: 'shufflewick', type: 'server_unreachable', requestId: 'r1' }]);
    expect(notice()).toBe('This lesson cannot go on: Out of memory.');
    expect(barText()).toBe('Reach six.');
    await play(page, 2, 0);
    expect(lastAnswer(page)).toEqual({ ok: false, reason: 'This lesson cannot go on: Out of memory.' });
    await retry(page);
    await play(page, 1, 0);
    expect(lastAnswer(page)).toEqual({ ok: true });
    expect(lastTotal(page)).toBe(4);
  });
});
