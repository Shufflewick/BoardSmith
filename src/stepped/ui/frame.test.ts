// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import CheckersBoard from '../examples/CheckersBoard.vue';
import { checkers } from '../examples/checkers.js';
import { addressedTo, defineSchema, events, nextPick, offers, play, rulesFor, start, value, view, type GameEvent, type State } from '../index.js';
import type { FrameHostMessage, FramePageMessage } from '../frame-messages.js';
import { connectFrame, mountTable, type FirstTurnTip, type Frame } from './frame.js';
import { definePlayerPreferences } from '../../ui/player-preferences.js';
import { useSeat, type Labels } from './seat.js';
import TablePage from './TablePage.vue';
import { jumpPosition, sent } from './table.test-helper.js';
import { fakeViewport } from '../../ui/composables/fake-viewport.test-helper.js';

class StillResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}
let viewport: ReturnType<typeof fakeViewport>;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', StillResizeObserver);
  localStorage.clear();
  viewport = fakeViewport({ width: 1440, height: 900 });
});
afterEach(() => {
  viewport.restore();
  vi.unstubAllGlobals();
});

// A host page as the Pub's play page is: it holds the table, answers each request from the rules, and posts the whole view after a move.
function hostPage(first: State<unknown>, unreachable: (request: Extract<FramePageMessage, { type: 'server_request' }>) => boolean = () => false, options: { readonly tip?: FirstTurnTip; readonly movesEnd?: boolean } = {}) {
  let state = first;
  const posted: FramePageMessage[] = [];
  const frame = connectFrame((message) => {
    posted.push(sent(message));
    if (message.type !== 'server_request') return;
    const { requestId } = message;
    if (unreachable(message)) return queueMicrotask(() => frame.receive({ source: 'shufflewick', type: 'server_unreachable', requestId }));
    const reply = (result: Extract<FrameHostMessage, { type: 'server_response' }>['result']) =>
      queueMicrotask(() => frame.receive(sent({ source: 'shufflewick', type: 'server_response', requestId, result })));
    if (message.op === 'nextPick') return reply(nextPick(checkers as never, state, { seat: 1, ...message.payload }));
    if (message.op === 'undo') return reply({ ok: false, reason: 'You have no moves to take back.' });
    const played = play(checkers as never, state, { seat: 1, ...message.payload });
    if (!played.ok) return reply(played);
    state = played.state;
    if (options.movesEnd === true) frame.receive({ source: 'shufflewick', type: 'game_state', view: { data: {}, derived: {} }, isComplete: true, winners: [1] });
    else showState();
    reply({ ok: true });
  }, options.tip);
  const showState = (canUndo = true) =>
    frame.receive(sent({ source: 'shufflewick', type: 'game_state', view: { ...view(checkers as never, state, 1), offers: offers(checkers as never, state)[1], canUndo }, log: ['Seat 1 moved.'], isComplete: false, winners: [] }));
  return { frame, posted, showState };
}

describe('a table page in the host frame', () => {
  it('shows the board the host sends, and plays a move made on it through server_request', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame, board: CheckersBoard } });
    host.showState();
    await flushPromises();
    expect(wrapper.find('[data-square="c7"] .checkers__piece').exists()).toBe(true);

    await wrapper.get('[data-square="c7"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-square="e5"]').trigger('click');
    await wrapper.get('[data-square="g3"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-square="g3"] .checkers__piece').exists()).toBe(true);
    expect(wrapper.find('[data-square="d6"] .checkers__piece').exists()).toBe(false);
    expect(host.posted.filter((message) => message.type === 'server_request').map((message) => message.type === 'server_request' && message.op)).toContain('play');
    expect(wrapper.text()).toContain('Seat 1 moved.');
  });

  it("shows a refused move's reason and ignores messages that are not the host's", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive({ source: 'someone-else', type: 'game_state', view: null });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'End Turn')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('Move a piece first');
  });

  it('ignores a host message whose type names no message, even a key every object has (#2146)', () => {
    const host = hostPage(jumpPosition());
    for (const type of ['__proto__', 'constructor', 'toString', 'teleport']) expect(() => host.frame.receive({ source: 'shufflewick', type })).not.toThrow();
  });

  it("words a pick's options in the Action Panel as the game's labels say, from the seat's view", async () => {
    const host = hostPage(jumpPosition());
    const labels: Labels<typeof checkers> = { option: ({ pick, option, view }) => (pick === 'piece' ? `The man on ${view.data.pieces[option]!.square}` : undefined) };
    const wrapper = mount(TablePage, { props: { frame: host.frame, labels } });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'Move')!.trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((button) => button.text())).toEqual(['The man on c7']);
  });

  it("draws the game in BoardSmith's one shell, the one every engine's page uses, with no layout of its own", () => {
    document.body.innerHTML = '<div id="app"></div>';
    vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    mountTable('#app', {});
    const page = document.querySelector('#app')!;
    for (const part of ['bs-seats', 'bs-board', 'bs-actionbar']) expect(page.querySelector(`[data-testid="${part}"]`), `no ${part}`).not.toBeNull();
    expect(page.querySelectorAll('.game-shell__game')).toHaveLength(1);
  });

  it('tells its host when it is ready that it says when a board plays a move back and when it shows the game over, so the host may wait for both', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const posted = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    mountTable('#app', {});
    expect(posted).toHaveBeenCalledWith({ source: 'shufflewick-game', type: 'game_ready', hostBar: true, playback: true, revealsGameOver: true }, '*');
  });

  it('refuses a labels file that exports no labels, saying what to export', () => {
    document.body.innerHTML = '<div id="app"></div>';
    for (const labels of [{}, { default: () => 'x' }]) {
      expect(() => mountTable('#app', { labels })).toThrow(
        'src/ui/labels.ts must default-export how the Action Panel words the game, such as `const labels: Labels<typeof game> = { move, prompt, option }; export default labels;`.',
      );
    }
  });

  it('takes a labels file that leaves one of its words out as undefined', () => {
    document.body.innerHTML = '<div id="app"></div>';
    vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    expect(() => mountTable('#app', { labels: { default: { move: undefined, option: () => 'x' } } })).not.toThrow();
  });

  it('refuses a labels file that words something the Action Panel does not, naming it', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const refused: [Record<string, unknown>, string][] = [
      [{ options: () => 'x' }, 'options as a function'],
      [{ option: 'x' }, 'option as a string'],
      [{ option: ['x'] }, 'option as a list of names'],
      [{ move: {} }, 'move as an object'],
      [{ destructive: 'bid' }, 'destructive as a string'],
      [{ destructive: ['bid', () => 'bid'] }, 'destructive as a list holding a function'],
      [{ destructive: [1n] }, 'destructive as a list holding a bigint'],
    ];
    for (const [words, held] of refused) {
      expect(() => mountTable('#app', { labels: { default: words } })).toThrow(
        `src/ui/labels.ts has ${held}, but the Action Panel takes only move, prompt and option, each a function, and destructive, a list of move names.`,
      );
    }
  });

  it('takes a labels file that names the destructive moves', () => {
    document.body.innerHTML = '<div id="app"></div>';
    vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    expect(() => mountTable('#app', { labels: { default: { destructive: ['jump'] } } })).not.toThrow();
  });

  it("lists the game's preferences in the gear beside Reduce motion and Sound, changing the ones the board reads", async () => {
    document.body.innerHTML = '<div id="app"></div>';
    vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    const preferences = definePlayerPreferences('windup', { flicker: { label: 'Slowed units flicker', default: true } });
    mountTable('#app', { preferences: { default: preferences } });
    document.querySelector<HTMLElement>('[aria-label="Game controls"]')!.click();
    await flushPromises();
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemcheckbox"]')];
    expect(items.map((item) => item.textContent!.trim())).toEqual(['Reduce motion', 'Sound', 'Slowed units flicker']);
    items[2]!.click();
    expect(preferences.use('flicker').value).toBe(false);
  });

  it('draws the page of a game whose preferences file has no default export, saying how to list them in the gear', () => {
    document.body.innerHTML = '<div id="app"></div>';
    vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    mountTable('#app', { preferences: {} });
    expect(document.querySelector('[data-testid="bs-board"]')).not.toBeNull();
    expect(errors.mock.calls).toEqual([
      ["src/ui/preferences.ts has no default export, so the game controls menu does not list the game's preferences. Default-export what definePlayerPreferences returns, such as `export default preferences;`."],
    ]);
  });

  it('refuses a preferences file whose default export did not come from definePlayerPreferences', () => {
    document.body.innerHTML = '<div id="app"></div>';
    for (const wrong of [null, { flicker: { label: 'Slowed units flicker', default: true } }]) {
      expect(() => mountTable('#app', { preferences: { default: wrong } })).toThrow(
        'src/ui/preferences.ts must default-export what definePlayerPreferences returns, such as `export default preferences;`.',
      );
    }
  });

  it('refuses a coverage file that exports no list of move names, saying what to export', () => {
    document.body.innerHTML = '<div id="app"></div>';
    expect(() => mountTable('#app', { board: CheckersBoard, coverage: { default: 'move' } })).toThrow(
      "src/ui/coverage.ts must default-export the names of the moves the board makes from start to finish, such as `const coverage: BoardCoverage<typeof game> = ['play']; export default coverage;`.",
    );
  });

  it('refuses a coverage file for a game with no board', () => {
    document.body.innerHTML = '<div id="app"></div>';
    expect(() => mountTable('#app', { coverage: { default: ['move'] } })).toThrow(
      'src/ui/coverage.ts names the moves src/ui/Board.vue makes, but the game has no src/ui/Board.vue. Add the board, or delete src/ui/coverage.ts.',
    );
  });

  it("closes the move the last viewer was making when the host names another viewer, so the next one never sees their picks", async () => {
    const host = hostPage(jumpPosition());
    const players = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }];
    host.frame.receive({ source: 'shufflewick', type: 'roster', viewer: 1, players });
    host.showState();
    await flushPromises();
    await host.frame.seat.start('move');
    expect(host.frame.seat.making).not.toBeNull();
    host.frame.receive({ source: 'shufflewick', type: 'roster', viewer: 2, players });
    expect(host.frame.seat.making).toBeNull();
  });

  it("shows the game's state as its fields when the game has no board", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.showState();
    await flushPromises();
    expect(wrapper.get('[aria-label="Game state"]').text()).toContain('turn1');
  });

  it("asks the host to undo at the seat's step, and shows why it was refused", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'Undo')!.trigger('click');
    await flushPromises();
    expect(host.posted.at(-1)).toMatchObject({ type: 'server_request', op: 'undo', payload: { step: 0 } });
    expect(wrapper.get('[role="alert"]').text()).toBe('You have no moves to take back.');
  });

  it('keeps the move, or the undo, and says the table could not be reached when the host answers server_unreachable, even after the same view again (#2163)', async () => {
    const host = hostPage(jumpPosition(), (message) => message.op !== 'nextPick' && (host.showState(), true));
    const wrapper = mount(TablePage, { props: { frame: host.frame, board: CheckersBoard } });
    host.showState();
    await flushPromises();
    for (const square of ['c7', 'e5', 'g3']) {
      await wrapper.get(`[data-square="${square}"]`).trigger('click');
      await flushPromises();
    }
    expect(wrapper.get('[role="alert"]').text()).toBe('The table could not be reached, so it may not have taken this. Try again.');
    expect(host.frame.seat.making).toMatchObject({ move: 'move', next: { name: 'path' } });
    host.frame.seat.cancel();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'Undo')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('The table could not be reached, so it may not have taken this. Try again.');
  });

  it("ignores an answer to a request the page loaded before it sent, so a host that reloads its frame cannot settle this page's request with it (#2167)", async () => {
    const state = jumpPosition();
    const pages: FramePageMessage[][] = [[], []];
    const [before, after] = pages.map((posted) => connectFrame((message) => posted.push(message))) as [Frame, Frame];
    for (const frame of [before, after]) {
      frame.receive(sent({ source: 'shufflewick', type: 'game_state', view: { ...view(checkers as never, state, 1), offers: offers(checkers as never, state)[1], canUndo: true }, isComplete: false, winners: [] }));
    }
    void before.seat.undo();
    const undoing = after.seat.undo();
    const [stale, asked] = pages.map((posted) => posted.find((message) => message.type === 'server_request' && message.op === 'undo')) as Extract<FramePageMessage, { type: 'server_request' }>[];
    after.receive(sent({ source: 'shufflewick', type: 'server_response', requestId: stale!.requestId, result: { ok: false, reason: 'The old seat has no move to take back.' } }));
    after.receive(sent({ source: 'shufflewick', type: 'server_response', requestId: asked!.requestId, result: { ok: true } }));
    await undoing;
    expect(after.seat.error).toBeNull();
  });

  it('offers no Undo when the host says the seat has no move to take back', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.showState(false);
    await flushPromises();
    expect(wrapper.findAll('.bs-stepped-panel button').map((button) => button.text())).not.toContain('Undo');
  });

  it('says the game is over and who won, and offers no move or Undo', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive({ source: 'shufflewick', type: 'game_state', view: { data: {}, derived: {}, offers: { step: 4, moves: [] } }, isComplete: true, winners: [2] });
    await flushPromises();
    expect(wrapper.get('.bs-stepped-page__notice--ending').text()).toBe('The game is over. Seat 2 won.');
    expect(wrapper.findAll('.bs-stepped-panel button')).toEqual([]);
  });
});

describe("the game's first-turn tip on a table page", () => {
  const tip = { text: 'Jump a piece to take it.', game: 'Checkers' };
  const players = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }];
  const seated = (viewer: 1 | 'spectator' = 1, table: { readonly lost?: boolean; readonly movesEnd?: boolean } = {}) => {
    const host = hostPage(jumpPosition(), (request) => table.lost === true && request.op === 'play', { tip, movesEnd: table.movesEnd });
    const wrapper = mount(TablePage, { props: { frame: host.frame, board: CheckersBoard }, attachTo: document.body });
    host.frame.receive({ source: 'shufflewick', type: 'roster', viewer, players });
    host.showState();
    return { host, wrapper };
  };
  afterEach(() => document.body.replaceChildren());
  const shownTip = (wrapper: ReturnType<typeof mount>) => wrapper.find('[data-testid="bs-first-turn-tip"]');

  it("shows the tip above the board until the player's first move, and not in their later games", async () => {
    const { wrapper } = seated();
    await flushPromises();
    expect(shownTip(wrapper).text()).toContain('Jump a piece to take it.');
    expect(wrapper.find('.board-notice [data-testid="bs-first-turn-tip"]').exists()).toBe(true);

    await wrapper.get('[data-square="c7"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-square="e5"]').trigger('click');
    await wrapper.get('[data-square="g3"]').trigger('click');
    await flushPromises();
    expect(shownTip(wrapper).exists()).toBe(false);

    const later = seated();
    await flushPromises();
    expect(shownTip(later.wrapper).exists()).toBe(false);
  });

  it('is a note that says it is a tip, with a control named for dismissing it (#2196)', async () => {
    const { wrapper } = seated();
    await flushPromises();
    const note = wrapper.get('.board-notice [role="note"]');
    expect(note.text()).toMatch(/^Tip:\s*Jump a piece to take it\./);
    expect(note.get('button').attributes('aria-label')).toBe('Dismiss tip');
  });

  it('counts a first move that ends the game, or whose answer the host lost, as made', async () => {
    for (const table of [{ movesEnd: true }, { lost: true }]) {
      localStorage.clear();
      const { wrapper } = seated(1, table);
      await flushPromises();
      await wrapper.get('[data-square="c7"]').trigger('click');
      await flushPromises();
      await wrapper.get('[data-square="e5"]').trigger('click');
      await wrapper.get('[data-square="g3"]').trigger('click');
      await flushPromises();

      const later = seated();
      await flushPromises();
      expect({ table, tip: shownTip(later.wrapper).exists() }).toEqual({ table, tip: false });
    }
  });

  it('shows a reworded tip again to a player who dismissed the old one', async () => {
    const { wrapper } = seated();
    await flushPromises();
    await wrapper.get('[data-testid="bs-first-turn-tip"] button').trigger('click');
    const reworded = connectFrame(() => {}, { ...tip, text: 'Kings move both ways.' });
    reworded.receive({ source: 'shufflewick', type: 'roster', viewer: 1, players });
    expect(reworded.firstTurnTip).toBe('Kings move both ways.');
  });

  it('goes when the player dismisses it, leaving focus on the board, and does not come back in their later games', async () => {
    const { wrapper } = seated();
    await flushPromises();
    await wrapper.get('[data-testid="bs-first-turn-tip"] button').trigger('click');
    expect(shownTip(wrapper).exists()).toBe(false);
    expect(document.activeElement?.id).toBe('main');

    const later = seated();
    await flushPromises();
    expect(shownTip(later.wrapper).exists()).toBe(false);
  });

  it('shows no tip to a spectator, nor when the host says not to, as a tutorial does, and keeps it for the player\'s own game', async () => {
    const watching = seated('spectator');
    await flushPromises();
    expect(shownTip(watching.wrapper).exists()).toBe(false);

    const lesson = seated();
    lesson.host.frame.receive({ source: 'shufflewick', type: 'init', firstTurnTip: false });
    await flushPromises();
    expect(shownTip(lesson.wrapper).exists()).toBe(false);
    await lesson.wrapper.get('[data-square="c7"]').trigger('click');
    await flushPromises();
    await lesson.wrapper.get('[data-square="e5"]').trigger('click');
    await lesson.wrapper.get('[data-square="g3"]').trigger('click');
    await flushPromises();

    const own = seated();
    await flushPromises();
    expect(shownTip(own.wrapper).text()).toContain('Jump a piece to take it.');
  });
});

describe("the time limit's deadline on a table page", () => {
  const gameState = (frame: ReturnType<typeof connectFrame>, clock: object, isComplete = false) =>
    frame.receive({ source: 'shufflewick', type: 'game_state', view: { data: {}, derived: {}, offers: { step: 1, moves: [] } }, isComplete, winners: [], ...clock });

  it("reads the host's deadline on the page's own clock, however far apart the two clocks are", () => {
    const frame = connectFrame(() => {});
    gameState(frame, { deadlineAt: 1_000_030_000, serverNow: 1_000_000_000, receivedAt: 5_000 });
    expect(frame.seat.deadline).toBe(35_000);
  });

  it('reads none when the host sends no deadline, and none once the game is over', () => {
    const frame = connectFrame(() => {});
    gameState(frame, { deadlineAt: null, serverNow: 1_000, receivedAt: 1_000 });
    expect(frame.seat.deadline).toBeNull();
    gameState(frame, {});
    expect(frame.seat.deadline).toBeNull();
    gameState(frame, { deadlineAt: 31_000, serverNow: 1_000, receivedAt: 1_000 }, true);
    expect(frame.seat.deadline).toBeNull();
  });

  it("says why it reads none when the host's deadline comes without its clock", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const frame = connectFrame(() => {});
    gameState(frame, { deadlineAt: 31_000 });
    expect(frame.seat.deadline).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('serverNow and receivedAt'));
    error.mockRestore();
  });
});

describe('the players a table page marks as waited on (#2222)', () => {
  const players = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }, { seat: 3, name: 'Wren' }];
  const seated = (props: { readonly marksWaiting?: boolean } = {}) => {
    const frame = connectFrame(() => {});
    const wrapper = mount(TablePage, { props: { frame, ...props } });
    frame.receive({ source: 'shufflewick', type: 'roster', viewer: 1, players });
    const show = (awaiting?: unknown) => frame.receive({ source: 'shufflewick', type: 'game_state', view: { data: {}, derived: {}, offers: { step: 1, moves: [] } }, isComplete: false, winners: [], ...(awaiting === undefined ? {} : { awaiting }) });
    const cards = () => wrapper.findAll('.player-card').map((card) => ({ seat: Number(card.attributes('data-seat')), ring: card.find('.tok .ring').exists(), waited: card.classes('is-waited'), dimmed: card.classes('is-idle'), said: card.find('.player-name-row').text() }));
    return { frame, wrapper, show, cards };
  };

  it('rings every seat the host says it waits on, dims the rest, and tells a screen reader who is to move', async () => {
    const page = seated();
    page.show([2, 3]);
    await flushPromises();
    expect(page.cards()).toEqual([
      { seat: 1, ring: false, waited: false, dimmed: true, said: expect.not.stringContaining('to move') },
      { seat: 2, ring: true, waited: true, dimmed: false, said: expect.stringContaining('to move') },
      { seat: 3, ring: true, waited: true, dimmed: false, said: expect.stringContaining('to move') },
    ]);
  });

  it('marks and dims no one while the host waits on no seat, or sends no list, as a host built before the list does', async () => {
    const page = seated();
    page.show([2]);
    page.show([]);
    await flushPromises();
    expect(page.cards().some(({ ring, dimmed }) => ring || dimmed)).toBe(false);
    page.show([2]);
    page.show();
    await flushPromises();
    expect(page.cards().some(({ ring, dimmed }) => ring || dimmed)).toBe(false);
  });

  it("marks no one in a game whose rules turn the marker off, whatever the host sends", async () => {
    const page = seated({ marksWaiting: false });
    page.show([1, 2, 3]);
    await flushPromises();
    expect(page.cards().some(({ ring, dimmed }) => ring || dimmed)).toBe(false);
  });

  it("keeps marking the seat it marked while the board plays a move back, so the marks never tell what the board has yet to show", async () => {
    const page = seated();
    let ended = () => {};
    page.frame.seat.onEvent(() => page.frame.seat.hold('The battle is playing.', new Promise<void>((resolve) => (ended = resolve))));
    page.show([1]);
    page.frame.receive({ source: 'shufflewick', type: 'game_state', view: { data: {}, derived: {}, offers: { step: 2, moves: [] } }, events: [{ type: 'battle' }], eventsId: 1, isComplete: false, winners: [], awaiting: [2] });
    await flushPromises();
    expect(page.cards().filter(({ ring }) => ring).map(({ seat }) => seat)).toEqual([1]);
    ended();
    await flushPromises();
    expect(page.cards().filter(({ ring }) => ring).map(({ seat }) => seat)).toEqual([2]);
  });

  it('ignores a list that is not of seats, saying why, and marks no one', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = seated();
    page.show(['2']);
    await flushPromises();
    expect(page.cards().some(({ ring, dimmed }) => ring || dimmed)).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('awaiting must list'));
    error.mockRestore();
  });
});

type Added = { type: 'added'; amount: number; by: number };
const adding = rulesFor(defineSchema({ total: value<number>() }), { events: events<Added>() });
const counting = adding.game({
  name: 'Counting',
  players: { min: 1, max: 1 },
  setup: () => ({ total: 0 }),
  moves: {
    add: adding
      .move({ label: 'Add', who: () => 1 })
      .choose('amount', () => [1, 2])
      .apply(({ draft, seat, picks, emit }) => {
        draft.total += picks.amount;
        emit({ type: 'added', amount: picks.amount, by: seat });
      }),
  },
});

// A board that lists the events its seat is told, as one that animates them would hear them.
function listening(heard: Added[]) {
  return defineComponent(() => {
    const seat = useSeat<typeof counting>();
    seat.onEvent((event) => {
      expectTypeOf(event).toEqualTypeOf<GameEvent<typeof counting>>();
      heard.push(event);
    });
    return () => h('p', `${heard.length} heard`);
  });
}

describe("the rules' events on a table page", () => {
  it('hands the board each event a game_state carries, once, and none from a resent state', async () => {
    let state = start(counting, { seed: 'events', seats: 1 }).state;
    const frame = connectFrame((message) => {
      if (message.type === 'server_request' && message.op === 'nextPick') {
        const { requestId } = message;
        queueMicrotask(() => frame.receive(sent({ source: 'shufflewick', type: 'server_response', requestId, result: nextPick(counting, state, { seat: 1, ...message.payload }) })));
      }
    });
    const gameState = (extra: object = {}) =>
      frame.receive(sent({ source: 'shufflewick', type: 'game_state', view: { ...view(counting, state, 1), offers: offers(counting, state)[1] }, isComplete: false, winners: [], ...extra }));
    const heard: Added[] = [];
    mount(TablePage, { props: { frame, board: listening(heard) } });
    gameState();

    const played = play(counting, state, { seat: 1, move: 'add', picks: { amount: 2 }, step: 0 });
    if (!played.ok) throw new Error(played.reason);
    state = played.state;
    gameState({ events: addressedTo(played.events, 1) });
    gameState();
    await flushPromises();

    expect(heard).toEqual([{ type: 'added', amount: 2, by: 1 }]);
  });

  it('stops handing a board events once it is unmounted', () => {
    const frame = connectFrame(() => {});
    const heard: Added[] = [];
    const wrapper = mount(TablePage, { props: { frame, board: listening(heard) } });
    wrapper.unmount();
    frame.receive({ source: 'shufflewick', type: 'game_state', view: { data: { total: 1 }, derived: {} }, events: [{ type: 'added', amount: 1, by: 1 }], isComplete: false, winners: [] });
    expect(heard).toEqual([]);
  });
});

describe("the host's bar on a table page", () => {
  const offer = (chrome: object) => ({ source: 'shufflewick', type: 'host_chrome', ...chrome });

  it("draws the items the host offers and sends the one picked as host_action", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    expect(wrapper.find('[aria-label="Shufflewick"]').exists()).toBe(false);
    host.frame.receive(offer({ items: ['leave', 'home', 'chat'], unread: { chat: 2 }, theme: { '--bsg-accent': '#00d9ff' } }));
    await flushPromises();
    const bar = wrapper.get('[aria-label="Shufflewick"]');
    expect(bar.findAll('button').map((button) => button.attributes('aria-label'))).toEqual(['Back to Shufflewick', 'Table chat, 2 unread', 'Leave table']);
    expect(bar.attributes('style')).toContain('--bsg-accent: #00d9ff');
    expect(wrapper.findAll('[aria-label="Leave table"]'), 'the page draws each item once').toHaveLength(1);
    await bar.get('button[aria-label="Leave table"]').trigger('click');
    expect(host.posted.filter((message) => message.type === 'host_action')).toEqual([{ source: 'shufflewick-game', type: 'host_action', action: 'leave' }]);
  });

  it("shows the host's notice, its waiting update and a lost connection, and Reload sends reload_update", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive(offer({ items: ['reload_update'], notice: 'Bots are taking their turns', connection: 'lost' }));
    await flushPromises();
    expect(wrapper.findAll('[role="status"]').map((status) => status.text())).toEqual([
      'Bots are taking their turnsA new version of the game is ready.Reload',
      'Your connection was lost. Reconnecting...',
    ]);
    await wrapper.findAll('button').find((button) => button.text() === 'Reload')!.trigger('click');
    expect(host.posted.at(-1)).toEqual({ source: 'shufflewick-game', type: 'host_action', action: 'reload_update' });
  });

  it("opens Help at the host's helpUrl rather than asking the host", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive(offer({ items: ['help'], helpUrl: 'https://example.com/rules' }));
    await flushPromises();
    const help = wrapper.get('[aria-label="Shufflewick"] a[aria-label="Rules and tutorials"]');
    expect(help.attributes('href')).toBe('https://example.com/rules');
    await help.trigger('click');
    expect(host.posted.some((message) => message.type === 'host_action')).toBe(false);
  });

  it('keeps the bar it had and says why when a host_chrome message is malformed', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    host.frame.receive(offer({ items: ['home'] }));
    host.frame.receive(offer({ items: ['home', 'teleport'] }));
    await flushPromises();
    expect(wrapper.findAll('[aria-label="Shufflewick"] button').map((button) => button.attributes('aria-label'))).toEqual(['Back to Shufflewick']);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
    errors.mockRestore();
  });

  it("colours each seat as the host's init theme says, so a board drawn with --bsg-seat-N shows the colours players chose (#2115)", () => {
    const host = hostPage(jumpPosition());
    host.frame.receive({ source: 'shufflewick', type: 'init', theme: { '--bsg-seat-1': '#123456', '--bsg-seat-7': '#abcdef' } });
    expect(document.documentElement.style.getPropertyValue('--bsg-seat-1')).toBe('#123456');
    expect(document.documentElement.style.getPropertyValue('--bsg-seat-7')).toBe('#abcdef');
    for (const seat of [1, 7]) document.documentElement.style.removeProperty(`--bsg-seat-${seat}`);
  });

  it("applies the host's safe area, so the bar clears a notch", () => {
    const host = hostPage(jumpPosition());
    host.frame.receive({ source: 'shufflewick', type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 });
    expect(document.documentElement.style.getPropertyValue('--bsg-safe-top')).toBe('47px');
    expect(document.documentElement.style.getPropertyValue('--bsg-safe-bottom')).toBe('34px');
    for (const side of ['top', 'right', 'bottom', 'left']) document.documentElement.style.removeProperty(`--bsg-safe-${side}`);
  });
});
