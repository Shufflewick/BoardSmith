// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import CheckersBoard from '../examples/CheckersBoard.vue';
import { checkers } from '../examples/checkers.js';
import { addressedTo, defineSchema, events, nextPick, choices, play, rulesFor, start, value, view, type GameEvent, type State } from '../index.js';
import { PAGE_FORMAT_VERSION, type FromHost, type FromPage, type HostChrome, type ShownView, type TimeLimit } from '../../ui/host/format.js';
import { connectFrame, mountTable, type FirstTurnTip, type Frame } from './frame.js';
import { defineUi } from '../../ui/define-ui.js';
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
  vi.restoreAllMocks();
});

// A host page as the Pub's play page is: it holds the table, answers each request from the rules, and posts the whole view after a move.
function hostPage(first: State<unknown>, unreachable: (request: Extract<FromPage, { type: 'request' }>) => boolean = () => false, options: { readonly tip?: FirstTurnTip; readonly movesEnd?: boolean } = {}) {
  let state = first;
  const posted: FromPage[] = [];
  const frame = connectFrame((message) => {
    posted.push(sent(message));
    if (message.type !== 'request') return;
    const { requestId } = message;
    if (unreachable(message)) return queueMicrotask(() => frame.receive({ type: 'unreachable', requestId }));
    const reply = (result: Extract<FromHost, { type: 'answer' }>['result']) =>
      queueMicrotask(() => frame.receive(sent({ type: 'answer', requestId, result })));
    if (message.op === 'nextPick') return reply(nextPick(checkers as never, state, { seat: 1, ...message.payload }));
    if (message.op === 'undo') return reply({ ok: false, reason: 'You have no moves to take back.' });
    const played = play(checkers as never, state, { seat: 1, ...message.payload });
    if (!played.ok) return reply(played);
    state = played.state;
    if (options.movesEnd === true) frame.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: [], ending: { winners: [1] } });
    else showState();
    reply({ ok: true });
  }, { firstTurnTip: options.tip });
  const showState = (canUndo = true) =>
    frame.receive(sent({ type: 'game_state', view: { ...view(checkers as never, state, 1), offers: choices(checkers as never, state)[1], canUndo } as ShownView, log: ['Seat 1 moved.'], ending: null }));
  return { frame, posted, showState };
}

describe('a table page in the host frame', () => {
  it('shows the board the host sends, and plays a move made on it through a request', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame, ui: { board: CheckersBoard } } });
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
    expect(host.posted.filter((message) => message.type === 'request').map((message) => message.type === 'request' && message.op)).toContain('play');
    expect(wrapper.text()).toContain('Seat 1 moved.');
  });

  it("shows a refused move's reason", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'End Turn')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('Move a piece first');
  });

  it("words a pick's options in the Action Panel as the game's labels say, from the seat's view", async () => {
    const host = hostPage(jumpPosition());
    const labels: Labels<typeof checkers> = { option: ({ pick, option, view }) => (pick === 'piece' ? `The man on ${view.data.pieces[option]!.square}` : undefined) };
    const wrapper = mount(TablePage, { props: { frame: host.frame, ui: { labels } } });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'Move')!.trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((button) => button.text())).toEqual(['The man on c7']);
  });

  it("draws the game in BoardSmith's one shell, the one every engine's page uses, with no layout of its own", () => {
    document.body.innerHTML = '<div id="app"></div>';
    mountTable('#app', {});
    const page = document.querySelector('#app')!;
    for (const part of ['[data-testid="bs-seats"]', '[data-testid="bs-board"]', '[aria-controls="bs-actionbar"]']) expect(page.querySelector(part), `no ${part}`).not.toBeNull();
    expect(page.querySelectorAll('.game-shell__game')).toHaveLength(1);
  });

  it('tells whoever frames it only that it is ready', () => {
    document.body.innerHTML = '<div id="app"></div>';
    const host = { postMessage: vi.fn() };
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
    mountTable('#app', {});
    expect(host.postMessage.mock.calls).toEqual([[{ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, '*']]);
  });

  it('refuses a UI file whose default export did not come from defineUi, whose types catch a wrong name, saying what to export', () => {
    document.body.innerHTML = '<div id="app"></div>';
    for (const ui of [{}, { default: CheckersBoard }, { default: { board: CheckersBoard } }, { default: () => 'x' }]) {
      expect(() => mountTable('#app', { ui })).toThrow(
        'src/ui/index.ts must default-export what defineUi returns, such as `export default defineUi<typeof game>({ board: Board });`.',
      );
    }
  });

  it("shows the state in the board's place for dev's state view, keeping the rest of the game's UI (#2227)", async () => {
    document.body.innerHTML = '<div id="app"></div>';
    const preferences = definePlayerPreferences('comets', { flicker: { label: 'Comets flicker', default: true } });
    const Board = defineComponent({ render: () => h('p', { 'data-testid': 'own-board' }) });
    const ui = { default: defineUi<typeof checkers>({ board: Board, handles: ['move'], preferences }) };
    mountTable('#app', { ui });
    expect(document.querySelector('[data-testid="own-board"]')).not.toBeNull();
    document.body.innerHTML = '<div id="app"></div>';
    mountTable('#app', { ui, stateView: true });
    expect(document.querySelector('[data-testid="own-board"]')).toBeNull();
    document.querySelector<HTMLElement>('[aria-label="Game controls"]')!.click();
    await flushPromises();
    expect(document.querySelector('[role="menu"]')!.textContent).toContain('Comets flicker');
  });

  it("lists the game's preferences in the gear beside Reduce motion and Sound, changing the ones the board reads", async () => {
    document.body.innerHTML = '<div id="app"></div>';
    const preferences = definePlayerPreferences('comets', { flicker: { label: 'Comets flicker', default: true } });
    mountTable('#app', { ui: { default: defineUi<typeof checkers>({ preferences }) } });
    document.querySelector<HTMLElement>('[aria-label="Game controls"]')!.click();
    await flushPromises();
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemcheckbox"]')];
    expect(items.map((item) => item.textContent!.trim())).toEqual(['Reduce motion', 'Sound', 'Comets flicker']);
    items[2]!.click();
    expect(preferences.use('flicker').value).toBe(false);
  });

  it("closes the move the last viewer was making when the host names another viewer, so the next one never sees their picks", async () => {
    const host = hostPage(jumpPosition());
    const players = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }];
    host.frame.receive({ type: 'roster', viewer: 1, players });
    host.showState();
    await flushPromises();
    await host.frame.seat.start('move');
    expect(host.frame.seat.making).not.toBeNull();
    host.frame.receive({ type: 'roster', viewer: 2, players });
    expect(host.frame.seat.making).toBeNull();
  });

  it("drops why the last viewer was refused when the host names another viewer (#2265)", async () => {
    const host = hostPage(jumpPosition());
    const players = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }];
    host.frame.receive({ type: 'roster', viewer: 1, players });
    host.showState();
    await host.frame.seat.undo();
    expect(host.frame.seat.error).toBe('You have no moves to take back.');
    host.frame.receive({ type: 'roster', viewer: 2, players });
    expect(host.frame.seat.error).toBeNull();
  });

  describe('when the host names another viewer while the last one awaits an answer (#2274)', () => {
    const players = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }];
    // Every seat may pass at the same step, as where all act at once.
    const turned = async (ask: (seat: Frame['seat']) => Promise<void>) => {
      const asked: Extract<FromPage, { type: 'request' }>[] = [];
      const frame = connectFrame((message) => {
        if (message.type === 'request') asked.push(message);
      });
      const show = (viewer: number) => {
        frame.receive({ type: 'roster', viewer, players });
        frame.receive({ type: 'game_state', view: { data: {}, derived: {}, canUndo: true, offers: { step: 3, moves: [{ move: 'pass', label: 'Pass', order: 0, available: true }], first: { pass: null } } }, log: [], ending: null });
      };
      show(1);
      void ask(frame.seat);
      show(2);
      return { frame, asked, last: asked[0]!.requestId };
    };

    it.each([
      ['a move', (seat: Frame['seat']) => seat.start('pass')],
      ['an undo', (seat: Frame['seat']) => seat.undo()],
    ])('tells the new viewer nothing of %s the table refused the last one or never answered', async (_, ask) => {
      const refused = await turned(ask);
      refused.frame.receive({ type: 'answer', requestId: refused.last, result: { ok: false, reason: 'Ivy may not.' } });
      const lost = await turned(ask);
      lost.frame.receive({ type: 'unreachable', requestId: lost.last });
      await flushPromises();
      expect([refused.frame.seat.error, lost.frame.seat.error]).toEqual([null, null]);
    });

    it('names whom the page showed in each request, so a host that turned it to another viewer can tell theirs apart', async () => {
      const { frame, asked } = await turned((seat) => seat.start('pass'));
      void frame.seat.start('pass');
      void frame.seat.undo();
      expect(asked.map(({ op, viewer }) => [op, viewer])).toEqual([['play', 1], ['play', 2], ['undo', 2]]);
    });

    it("sends the new viewer's move made at the same step, once however often it is pressed, whatever became of the last one's", async () => {
      const { frame, asked, last } = await turned((seat) => seat.start('pass'));
      void frame.seat.start('pass');
      expect(asked).toHaveLength(2);
      frame.receive({ type: 'answer', requestId: last, result: { ok: false, reason: 'Ivy may not.' } });
      await flushPromises();
      void frame.seat.start('pass');
      expect(asked).toHaveLength(2);
    });
  });

  it("shows the game's state as its fields when the game has no board", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    expect(wrapper.find('[aria-label="Game state"]').exists()).toBe(false);
    expect(wrapper.find('#bs-actionbar').exists()).toBe(false);
    host.showState();
    await flushPromises();
    expect(wrapper.get('[aria-label="Game state"]').text()).toContain('Turn1');
  });

  it("asks the host to undo at the seat's step, and shows why it was refused", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'Undo')!.trigger('click');
    await flushPromises();
    expect(host.posted.at(-1)).toMatchObject({ type: 'request', op: 'undo', payload: { step: 0 } });
    expect(wrapper.get('[role="alert"]').text()).toBe('You have no moves to take back.');
  });

  it('keeps the move, or the undo, and says the table could not be reached when the host answers unreachable, even after the same view again (#2163)', async () => {
    const host = hostPage(jumpPosition(), (message) => message.op !== 'nextPick' && (host.showState(), true));
    const wrapper = mount(TablePage, { props: { frame: host.frame, ui: { board: CheckersBoard } } });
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
    const pages: FromPage[][] = [[], []];
    const [before, after] = pages.map((posted) => connectFrame((message) => posted.push(message))) as [Frame, Frame];
    for (const frame of [before, after]) {
      frame.receive(sent({ type: 'game_state', view: { ...view(checkers as never, state, 1), offers: choices(checkers as never, state)[1], canUndo: true } as ShownView, log: [], ending: null }));
    }
    void before.seat.undo();
    const undoing = after.seat.undo();
    const [stale, asked] = pages.map((posted) => posted.find((message) => message.type === 'request' && message.op === 'undo')) as Extract<FromPage, { type: 'request' }>[];
    after.receive(sent({ type: 'answer', requestId: stale!.requestId, result: { ok: false, reason: 'The old seat has no move to take back.' } }));
    after.receive(sent({ type: 'answer', requestId: asked!.requestId, result: { ok: true } }));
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
    host.frame.receive({ type: 'game_state', view: { data: {}, derived: {}, offers: { step: 4, moves: [], first: {} } }, log: [], ending: { winners: [2] } });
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
    const wrapper = mount(TablePage, { props: { frame: host.frame, ui: { board: CheckersBoard } }, attachTo: document.body });
    host.frame.receive({ type: 'roster', viewer, players });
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
    const reworded = connectFrame(() => {}, { firstTurnTip: { ...tip, text: 'Kings move both ways.' } });
    reworded.receive({ type: 'roster', viewer: 1, players });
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
    lesson.host.frame.receive({ type: 'init', firstTurnTip: false });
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

describe('the message log of a world', () => {
  it('names nobody, so what one player did is never put down to whoever holds the seat next (#2264)', () => {
    const page = connectFrame(() => {}, { world: true });
    const roster = (name: string) => page.receive({ type: 'roster', viewer: 1, players: [{ seat: 1, name: 'Ivy' }, { seat: 2, name }] });
    roster('Rook');
    page.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 2 stole the crown.'], ending: null });
    roster('Wren');
    expect([page.log, page.seat.nameOf(2)]).toEqual([['Seat 2 stole the crown.'], 'Wren']);
  });
});

describe('a player named "You"', () => {
  it.each([['You', 1], ['YOU', 1], ['You', 2]])('is told apart from the reader by seat, whoever reads: %s, read by seat %i', (name, viewer) => {
    const page = connectFrame(() => {});
    page.receive({ type: 'roster', viewer, players: [{ seat: 1, name: 'Youssef' }, { seat: 2, name }] });
    page.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 2 wins.'], ending: null });
    expect([page.seat.nameOf(1), page.seat.nameOf(2), page.log]).toEqual(['Youssef', `${name} (seat 2)`, [`${name} (seat 2) wins.`]]);
  });
});

describe("the time limit's deadline on a table page", () => {
  const gameState = (frame: ReturnType<typeof connectFrame>, timeLimit?: TimeLimit | null, ending: { winners: [] } | null = null) =>
    frame.receive({ type: 'game_state', view: { data: {}, derived: {}, offers: { step: 1, moves: [], first: {} } }, log: [], ending, timeLimit });

  it("reads the host's deadline on the page's own clock, however far apart the two clocks are", () => {
    const frame = connectFrame(() => {});
    gameState(frame, { deadlineAt: 1_000_030_000, serverNow: 1_000_000_000, receivedAt: 5_000 });
    expect(frame.seat.deadline).toBe(35_000);
  });

  it('reads none when the host sends no deadline, and none once the game is over', () => {
    const frame = connectFrame(() => {});
    gameState(frame, null);
    expect(frame.seat.deadline).toBeNull();
    gameState(frame);
    expect(frame.seat.deadline).toBeNull();
    gameState(frame, { deadlineAt: 31_000, serverNow: 1_000, receivedAt: 1_000 }, { winners: [] });
    expect(frame.seat.deadline).toBeNull();
  });

});

describe('the players a table page marks as waited on (#2222)', () => {
  const players = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }, { seat: 3, name: 'Wren' }];
  const seated = (props: { readonly marksWaiting?: boolean } = {}) => {
    const frame = connectFrame(() => {});
    const wrapper = mount(TablePage, { props: { frame, ...props } });
    frame.receive({ type: 'roster', viewer: 1, players });
    const show = (awaiting?: readonly number[]) => frame.receive({ type: 'game_state', view: { data: {}, derived: {}, offers: { step: 1, moves: [], first: {} } }, log: [], ending: null, ...(awaiting === undefined ? {} : { awaiting }) });
    const cards = () => wrapper.findAll('.player-card').map((card) => ({ seat: Number(card.attributes('data-seat')), ring: card.find('.tok .ring').exists(), waited: card.classes('is-waited'), said: card.find('.player-name-row').text() }));
    return { frame, wrapper, show, cards };
  };

  it('rings every seat the host says it waits on and no other, and tells a screen reader who is to move', async () => {
    const page = seated();
    page.show([2, 3]);
    await flushPromises();
    expect(page.cards()).toEqual([
      { seat: 1, ring: false, waited: false, said: expect.not.stringContaining('to move') },
      { seat: 2, ring: true, waited: true, said: expect.stringContaining('to move') },
      { seat: 3, ring: true, waited: true, said: expect.stringContaining('to move') },
    ]);
  });

  it('marks no one while the host waits on no seat, or sends no list', async () => {
    const page = seated();
    page.show([2]);
    page.show([]);
    await flushPromises();
    expect(page.cards().some(({ ring }) => ring)).toBe(false);
    page.show([2]);
    page.show();
    await flushPromises();
    expect(page.cards().some(({ ring }) => ring)).toBe(false);
  });

  it("marks no one in a game whose rules turn the marker off, whatever the host sends", async () => {
    const page = seated({ marksWaiting: false });
    page.show([1, 2, 3]);
    await flushPromises();
    expect(page.cards().some(({ ring }) => ring)).toBe(false);
  });

  it("keeps marking the seat it marked while the board plays a move back, so the marks never tell what the board has yet to show", async () => {
    const page = seated();
    let ended = () => {};
    page.frame.seat.onEvent(() => page.frame.seat.hold('The battle is playing.', new Promise<void>((resolve) => (ended = resolve))));
    page.show([1]);
    page.frame.receive({ type: 'game_state', view: { data: {}, derived: {}, offers: { step: 2, moves: [], first: {} } }, events: [{ type: 'battle' }], eventsId: 1, log: [], ending: null, awaiting: [2] });
    await flushPromises();
    expect(page.cards().filter(({ ring }) => ring).map(({ seat }) => seat)).toEqual([1]);
    ended();
    await flushPromises();
    expect(page.cards().filter(({ ring }) => ring).map(({ seat }) => seat)).toEqual([2]);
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
      if (message.type === 'request' && message.op === 'nextPick') {
        const { requestId } = message;
        queueMicrotask(() => frame.receive(sent({ type: 'answer', requestId, result: nextPick(counting, state, { seat: 1, ...message.payload }) })));
      }
    });
    const gameState = (extra: object = {}) =>
      frame.receive(sent({ type: 'game_state', view: { ...view(counting, state, 1), offers: choices(counting, state)[1] }, log: [], ending: null, ...extra }));
    const heard: Added[] = [];
    mount(TablePage, { props: { frame, ui: { board: listening(heard) } } });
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
    const wrapper = mount(TablePage, { props: { frame, ui: { board: listening(heard) } } });
    wrapper.unmount();
    frame.receive({ type: 'game_state', view: { data: { total: 1 }, derived: {} }, events: [{ type: 'added', amount: 1, by: 1 }], eventsId: 1, log: [], ending: null });
    expect(heard).toEqual([]);
  });
});

describe("the host's bar on a table page", () => {
  const offer = (chrome: HostChrome) => ({ type: 'host_chrome' as const, ...chrome });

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
    expect(host.posted.filter((message) => message.type === 'host_action')).toEqual([{ type: 'host_action', action: 'leave' }]);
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
    expect(host.posted.at(-1)).toEqual({ type: 'host_action', action: 'reload_update' });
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

  it("colours each seat as the host's init theme says, so a board drawn with --bsg-seat-N shows the colours players chose (#2115)", () => {
    const host = hostPage(jumpPosition());
    host.frame.receive({ type: 'init', theme: { '--bsg-seat-1': '#123456', '--bsg-seat-7': '#abcdef' } });
    expect(document.documentElement.style.getPropertyValue('--bsg-seat-1')).toBe('#123456');
    expect(document.documentElement.style.getPropertyValue('--bsg-seat-7')).toBe('#abcdef');
    for (const seat of [1, 7]) document.documentElement.style.removeProperty(`--bsg-seat-${seat}`);
  });

  it("applies the host's safe area, so the bar clears a notch", () => {
    const host = hostPage(jumpPosition());
    host.frame.receive({ type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 });
    expect(document.documentElement.style.getPropertyValue('--bsg-safe-top')).toBe('47px');
    expect(document.documentElement.style.getPropertyValue('--bsg-safe-bottom')).toBe('34px');
    for (const side of ['top', 'right', 'bottom', 'left']) document.documentElement.style.removeProperty(`--bsg-safe-${side}`);
  });
});
