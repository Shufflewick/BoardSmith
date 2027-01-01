// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import CheckersBoard from '../examples/CheckersBoard.vue';
import { checkers } from '../examples/checkers.js';
import { createState, defineSchema, nextPick, choices, perSeat, play, rulesFor, value, view, type State } from '../index.js';
import { posted, readFromHost, type FromHost, type FromPage } from '../../ui/host/format.js';
import { connectFrame } from './frame.js';
import { useSeat } from './seat.js';
import { type AnyTableUi, type TableUi } from '../../ui/define-ui.js';
import TablePage from './TablePage.vue';
import { jumpPosition, sent } from './table.test-helper.js';
import { fakeViewport } from '../../ui/composables/fake-viewport.test-helper.js';

class StillResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}

const mounted: VueWrapper[] = [];
let viewport: ReturnType<typeof fakeViewport>;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', StillResizeObserver);
  localStorage.clear();
  viewport = fakeViewport({ width: 1440, height: 900 });
});
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  viewport.restore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
});

// A host page as the Pub's play page is: it answers each request from the rules and posts the whole view after a move.
function hostPage(first: State<unknown> = jumpPosition()) {
  let state = first;
  const told: FromPage[] = [];
  const frame = connectFrame((message) => {
    told.push(sent(message));
    if (message.type !== 'request') return;
    const { requestId } = message;
    const reply = (result: Extract<FromHost, { type: 'answer' }>['result']) =>
      queueMicrotask(() => frame.receive(sent({ type: 'answer', requestId, result })));
    if (message.op === 'nextPick') return reply(nextPick(checkers as never, state, { seat: 1, ...message.payload }));
    if (message.op === 'undo') return reply({ ok: false, reason: 'You have no moves to take back.' });
    const played = play(checkers as never, state, { seat: 1, ...message.payload });
    if (!played.ok) return reply(played);
    state = played.state;
    showState();
    reply({ ok: true });
  });
  // Read as the page reads it off its window, so no test shows the page what no host may send it.
  const receive = (message: object) => frame.receive(readFromHost(sent(posted(message as FromHost)))!);
  const showState = (seat = 1) =>
    receive({ type: 'game_state', view: { ...view(checkers as never, state, seat), offers: choices(checkers as never, state)[seat], canUndo: true }, log: ['Seat 1 moved.'], ending: null });
  const roster = (viewer: number | 'spectator' = 1, players: readonly object[] = [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }]) => receive({ type: 'roster', viewer, players });
  return { frame, posted: told, receive, showState, roster };
}

function table(host: ReturnType<typeof hostPage>, ui: AnyTableUi = {}): VueWrapper {
  const wrapper = mount(TablePage, { props: { frame: host.frame, ui }, attachTo: document.body });
  mounted.push(wrapper);
  return wrapper;
}

const panel = (wrapper: VueWrapper) => wrapper.find('#bs-actionbar');
const actions = (wrapper: VueWrapper) => wrapper.get('.sidebar [aria-controls="bs-actionbar"]');
const closeActions = (wrapper: VueWrapper) => wrapper.find('[data-testid="bs-actionbar-close"]');
const cards = (wrapper: VueWrapper) =>
  wrapper.findAll('.side-scroll [role="listitem"]').map((card) => card.get('.player-name').text() + (card.find('.you-badge').exists() ? '(You)' : ''));
const button = (wrapper: VueWrapper, text: string) => wrapper.findAll('#bs-actionbar button').find((one) => one.text() === text);

const handling = (handles: TableUi<typeof checkers>['handles']) => ({ board: CheckersBoard, handles });

describe("the table page's players, as the host names them", () => {
  it('lists each seat the roster names and marks the one the page shows', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster(2);
    await flushPromises();
    expect(cards(wrapper)).toEqual(['Ivy', 'Rook(You)']);
  });

  it('marks no seat for a spectator', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster('spectator');
    await flushPromises();
    expect(cards(wrapper)).toEqual(['Ivy', 'Rook']);
  });

  it('shows a name as text, never as markup', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster(1, [{ seat: 1, name: '<b>Ivy</b>' }]);
    await flushPromises();
    expect(cards(wrapper)).toEqual(['<b>Ivy</b>(You)']);
    expect(wrapper.find('.side-scroll b').exists()).toBe(false);
  });

  const [ana, ben, cara, sam, sam4] = [{ seat: 1, name: 'Ana' }, { seat: 2, name: 'Ben' }, { seat: 3, name: 'Cara' }, { seat: 1, name: 'Sam' }, { seat: 4, name: 'Sam' }];
  const long = 'Maximilian-Alexander-Konstantin-von-und-zu-Hohenstein';
  it.each([
    ['one winner', [ana, ben], { winners: [2] }, 'Ben won.'],
    ['two winners', [ana, ben, cara], { winners: [1, 3] }, 'Ana and Cara won.'],
    ['everyone, as when a cooperative game is won', [ana, ben, cara], { winners: [1, 2, 3] }, 'Ana, Ben and Cara won.'],
    ['a solo game', [ana], { winners: [1] }, 'Ana won.'],
    ['a long name', [{ seat: 1, name: long }, ben], { winners: [1] }, `${long} won.`],
    ['a winner another player shares a name with', [sam, ben, sam4], { winners: [4] }, 'Sam (seat 4) won.'],
    ['winners who share a name, and one who does not', [sam, ben, sam4], { winners: [1, 2, 4] }, 'Sam (seat 1), Ben and Sam (seat 4) won.'],
    ['a seat the host does not list', [ana, ben], { winners: [1, 3] }, 'Ana and Seat 3 won.'],
    ['nobody, as when a cooperative game is lost (#2265)', [ana, ben], { winners: [] }, 'Everyone lost.'],
    ['a draw', [ana, ben], { draw: true }, ''],
  ] as const)('names who won in the ending line by the names the cards show: %s (#2253)', async (_, players, ending, said) => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster('spectator', [...players]);
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: [], ending });
    await flushPromises();
    expect(wrapper.get('.bs-stepped-page__notice--ending').text()).toBe(`The game is over.${said && ` ${said}`}`);
  });

  it('tells players who share a name apart by seat, in the cards as in the ending line (#2253)', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster(4, [sam, ben, sam4]);
    await flushPromises();
    expect(cards(wrapper)).toEqual(['Sam (seat 1)', 'Ben', 'Sam (seat 4)(You)']);
  });

  it("gives a board the words the cards use for each seat, as the roster changes, and a seat's number where the host names none (#2264)", async () => {
    const host = hostPage();
    const Names = defineComponent({
      setup() {
        const seat = useSeat<typeof checkers>();
        return () => h('p', { class: 'names' }, [1, 2, 4].map((number) => seat.nameOf(number)).join(', '));
      },
    });
    const wrapper = table(host, { board: Names });
    const names = () => wrapper.get('.names').text();
    expect(names()).toBe('Seat 1, Seat 2, Seat 4');
    host.roster('spectator', [sam, ben, sam4]);
    await flushPromises();
    expect(names()).toBe('Sam (seat 1), Ben, Sam (seat 4)');
    host.roster('spectator', [ben, sam4]);
    await flushPromises();
    expect(names()).toBe('Seat 1, Ben, Sam');
  });

  it('takes a new roster in place of the last, as a world sends when seats come and go', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster(1);
    host.roster(1, [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }, { seat: 5, name: 'Wren' }]);
    await flushPromises();
    expect(cards(wrapper)).toEqual(['Ivy(You)', 'Rook', 'Wren']);
  });

  it("colours each token with its seat's theme colour, and again when the theme changes", async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.receive({ type: 'init', theme: { '--bsg-seat-2': '#123456' } });
    host.roster(1);
    await flushPromises();
    const tokenColour = () => (wrapper.findAll('.side-scroll [role="listitem"]  .tok')[1]!.element as HTMLElement).style.getPropertyValue('--tc');
    expect(tokenColour()).toBe('#123456');
    host.receive({ type: 'init', theme: { '--bsg-seat-2': '#abcdef' } });
    await flushPromises();
    expect(tokenColour()).toBe('#abcdef');
  });
  it("colours a seat the theme leaves uncoloured with the theme's accent, so its letter is inked against that", async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.receive({ type: 'init', theme: { '--bsg-accent': '#f4e8c8' } });
    host.roster(1, [{ seat: 1, name: 'Ivy' }, { seat: 7, name: 'Wren' }]);
    await flushPromises();
    const token = wrapper.findAll('.side-scroll [role="listitem"] .tok')[1]!.element as HTMLElement;
    expect(token.style.getPropertyValue('--tc')).toBe('#f4e8c8');
  });
});

describe('the Action Panel on a table page', () => {
  it('starts OFF on a board that can make every move, opens from Actions and closes with X', async () => {
    const host = hostPage();
    const wrapper = table(host, handling(['move', 'endTurn']));
    host.showState();
    await flushPromises();
    expect(panel(wrapper).exists()).toBe(false);
    await actions(wrapper).trigger('click');
    expect(button(wrapper, 'Move')).toBeDefined();
    await closeActions(wrapper).trigger('click');
    expect(panel(wrapper).exists()).toBe(false);
  });

  it('is held open, with no way to close it, when the game has no board', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    expect(button(wrapper, 'Move')).toBeDefined();
    expect(closeActions(wrapper).exists()).toBe(false);
    expect(actions(wrapper).attributes('aria-disabled')).toBe('true');
  });

  it('is held open while a move the board does not declare is offered, and closes again when none is', async () => {
    const host = hostPage();
    const wrapper = table(host, handling(['move']));
    host.showState();
    await flushPromises();
    expect(panel(wrapper).exists(), 'only Move is available, which the board makes').toBe(false);

    await wrapper.get('[data-square="c7"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-square="e5"]').trigger('click');
    await wrapper.get('[data-square="g3"]').trigger('click');
    await flushPromises();
    expect(button(wrapper, 'End Turn'), 'End Turn is available, which the board cannot make').toBeDefined();
    expect(closeActions(wrapper).exists()).toBe(false);
    expect(localStorage.getItem('boardsmith-preference:boardsmith:actionPanel')).toBeNull();

    await button(wrapper, 'End Turn')!.trigger('click');
    await flushPromises();
    expect(panel(wrapper).exists(), 'with End Turn played, the panel goes back to the player\'s choice').toBe(false);
  });

  it('is held open when the board fails to draw, and says so over the board', async () => {
    const host = hostPage();
    const broken = defineComponent(() => () => {
      throw new Error('no squares');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const wrapper = table(host, { board: broken, handles: ['move', 'endTurn'] });
    host.showState();
    await flushPromises();
    expect(wrapper.get('[data-testid="bs-board"] [role="alert"]').text()).toBe('The board could not be drawn, so every move is in the Action Panel. no squares');
    expect(button(wrapper, 'Move')).toBeDefined();
    expect(closeActions(wrapper).exists()).toBe(false);
  });

  it('draws the board again on the next view after it failed, back to the panel the player chose', async () => {
    const host = hostPage();
    let broken = true;
    const flaky = defineComponent(() => () => {
      if (broken) throw new Error('no squares');
      return h('p', { class: 'drawn' }, 'Board');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const wrapper = table(host, { board: flaky, handles: ['move', 'endTurn'] });
    host.showState();
    await flushPromises();
    expect(panel(wrapper).exists()).toBe(true);
    broken = false;
    host.showState();
    await flushPromises();
    expect(wrapper.find('.drawn').exists()).toBe(true);
    expect(wrapper.find('[data-testid="bs-board"] [role="alert"]').exists()).toBe(false);
    expect(panel(wrapper).exists()).toBe(false);
  });

  it('draws a new board in place of one that failed', async () => {
    const host = hostPage();
    const broken = defineComponent(() => () => {
      throw new Error('no squares');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const wrapper = table(host, { board: broken, handles: ['move', 'endTurn'] });
    host.showState();
    await flushPromises();
    await wrapper.setProps({ ui: { board: defineComponent(() => () => h('p', { class: 'drawn' }, 'Board')) } });
    await flushPromises();
    expect(wrapper.find('.drawn').exists()).toBe(true);
  });

  it('keeps a board whose click handler throws, since it drew', async () => {
    const host = hostPage();
    const clumsy = defineComponent(() => () => h('button', { class: 'clumsy', onClick: () => Promise.reject(new Error('missed')) }, 'Press'));
    const app = { errorHandler: vi.fn() };
    const wrapper = mount(TablePage, { props: { frame: host.frame, ui: { board: clumsy, handles: ['move', 'endTurn'] } }, attachTo: document.body, global: { config: app } });
    mounted.push(wrapper);
    host.showState();
    await flushPromises();
    await wrapper.get('.clumsy').trigger('click');
    await flushPromises();
    expect(wrapper.find('.clumsy').exists()).toBe(true);
    expect(panel(wrapper).exists()).toBe(false);
    expect(app.errorHandler).toHaveBeenCalledWith(expect.objectContaining({ message: 'missed' }), expect.anything(), expect.anything());
  });

  it("opens for a player who has never chosen when the host's init says so", async () => {
    const host = hostPage();
    const wrapper = table(host, handling(['move', 'endTurn']));
    host.receive({ type: 'init', actionPanel: 'open' });
    host.showState();
    await flushPromises();
    expect(button(wrapper, 'Move')).toBeDefined();
  });

  it('brings a refusal into view in a panel scrolled past it', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    await button(wrapper, 'Undo')!.trigger('click');
    await flushPromises();
    const alert = wrapper.get('#bs-actionbar [role="alert"]');
    expect(alert.text()).toBe('You have no moves to take back.');
    expect(scrolled.mock.contexts).toContain(alert.element);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('is one Actions landmark while open', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    const landmarks = wrapper.findAll('[aria-label="Actions"]').filter((one) => one.element.tagName === 'SECTION' || one.attributes('role') === 'region');
    expect(landmarks).toHaveLength(1);
  });

  it('shows a refusal over the board while the panel is closed', async () => {
    const host = hostPage();
    const wrapper = table(host, handling(['move', 'endTurn']));
    host.showState();
    await flushPromises();
    await actions(wrapper).trigger('click');
    await button(wrapper, 'End Turn')!.trigger('click');
    await flushPromises();
    await closeActions(wrapper).trigger('click');
    expect(wrapper.get('.board-notice [role="alert"]').text()).toBe('Move a piece first');
    await actions(wrapper).trigger('click');
    expect(wrapper.findAll('[role="alert"]').map((alert) => alert.text())).toEqual(['Move a piece first']);
  });

  it('offers a seat the game is not waiting on its Undo, without marking Actions', async () => {
    const host = hostPage();
    const wrapper = table(host, handling(['move', 'endTurn']));
    host.roster(2);
    host.showState(2);
    await flushPromises();
    expect(actions(wrapper).attributes('aria-label')).toBe('Actions');
    await actions(wrapper).trigger('click');
    expect(button(wrapper, 'Undo')).toBeDefined();
  });
});

// Each seat's public score, and a word only its owner sees.
const tallySchema = defineSchema({ score: perSeat(value<number>()), secret: perSeat(value<string>(), { see: 'owner' }) });
const tallyRules = rulesFor(tallySchema);
const tally = tallyRules.game({
  name: 'Tally',
  players: { min: 2, max: 2 },
  setup: () => ({ score: { 1: 0, 2: 0 }, secret: { 1: 'ivy-secret', 2: 'rook-secret' } }),
  moves: { pass: tallyRules.move({ label: 'Pass', who: () => 1 }).apply(() => {}) },
});
const tallyAt = (scores: Record<number, number>) => createState({ schema: tallySchema, seed: 'tally', seats: 2, setup: () => ({ score: scores, secret: { 1: 'ivy-secret', 2: 'rook-secret' } }) });
const showTally = (host: ReturnType<typeof hostPage>, viewer: number | 'spectator', scores: Record<number, number>) =>
  host.receive({ type: 'game_state', view: view(tally as never, tallyAt(scores) as never, viewer as never), log: [], ending: null });

// A game's player stats: the seat's score in the strip, and in a card everything the viewer's view holds, so a leak would show.
const PlayerStats = defineComponent({
  props: { seat: { type: Number, required: true }, compact: { type: Boolean, required: true } },
  setup(props) {
    const seat = useSeat<typeof tally>();
    return () => {
      const data = seat.view?.data;
      if (data === undefined) return null;
      return props.compact ? h('span', { class: 'stat' }, `${data.score[props.seat]}`) : h('span', { class: 'stat' }, `score ${data.score[props.seat]} ${JSON.stringify(data)}`);
    };
  },
});

const stripStats = (wrapper: VueWrapper) => wrapper.findAll('.seat-strip .pt').map((token) => token.find('.stat').exists() ? token.get('.stat').text() : '');
const cardStats = (wrapper: VueWrapper) => wrapper.findAll('.side-scroll [role="listitem"]').map((card) => card.find('.stat').exists() ? card.get('.stat').text() : '');

describe("a game's player stats on the table page", () => {
  it('fills the phone strip with compact stats and the drawer cards with full ones, following the view', async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const wrapper = table(host, { stats: PlayerStats });
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    expect(stripStats(wrapper)).toEqual(['3', '5']);
    expect(cardStats(wrapper).map((text) => text.split(' ').slice(0, 2).join(' '))).toEqual(['score 3', 'score 5']);
    showTally(host, 1, { 1: 4, 2: 5 });
    await flushPromises();
    expect(stripStats(wrapper)).toEqual(['4', '5']);
  });

  it('fills the desktop cards with full stats', async () => {
    const host = hostPage();
    const wrapper = table(host, { stats: PlayerStats });
    host.roster(2);
    showTally(host, 2, { 1: 3, 2: 5 });
    await flushPromises();
    expect(cardStats(wrapper).map((text) => text.split(' ').slice(0, 2).join(' '))).toEqual(['score 3', 'score 5']);
  });

  it("keeps another seat's private data out of its card, and every seat's out of a spectator's", async () => {
    const host = hostPage();
    const wrapper = table(host, { stats: PlayerStats });
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    expect(cardStats(wrapper).join(' ')).toContain('ivy-secret');
    expect(cardStats(wrapper).join(' ')).not.toContain('rook-secret');
    host.roster('spectator');
    showTally(host, 'spectator', { 1: 3, 2: 5 });
    await flushPromises();
    expect(cardStats(wrapper)[0]).toMatch(/^score 3 /);
    expect(cardStats(wrapper).join(' ')).not.toMatch(/ivy-secret|rook-secret/);
  });

  it("shows no stats from the last viewer's view once the host names another, until that viewer's view comes", async () => {
    const host = hostPage();
    const wrapper = table(host, { stats: PlayerStats });
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    host.roster(2);
    await flushPromises();
    expect(cards(wrapper)).toEqual(['Ivy', 'Rook(You)']);
    expect(cardStats(wrapper)).toEqual(['', '']);
    showTally(host, 2, { 1: 3, 2: 5 });
    await flushPromises();
    expect(cardStats(wrapper).join(' ')).toContain('rook-secret');
    expect(cardStats(wrapper).join(' ')).not.toContain('ivy-secret');
  });

  it('keeps its stats when a world sends a new roster for the same viewer, as seats join and leave', async () => {
    const host = hostPage();
    const wrapper = table(host, { stats: PlayerStats });
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    host.roster(1, [{ seat: 1, name: 'Ivy' }]);
    await flushPromises();
    expect(cardStats(wrapper).map((text) => text.split(' ').slice(0, 2).join(' '))).toEqual(['score 3']);
  });

  it('holds the stats of a seat that joins until a view that holds it comes', async () => {
    const host = hostPage();
    const wrapper = table(host, { stats: PlayerStats });
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    host.roster(1, [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }, { seat: 3, name: 'Wren' }]);
    await flushPromises();
    expect(cardStats(wrapper).map((text) => text.split(' ').slice(0, 2).join(' '))).toEqual(['score 3', 'score 5', '']);
    showTally(host, 1, { 1: 3, 2: 5, 3: 1 });
    await flushPromises();
    expect(cardStats(wrapper).map((text) => text.split(' ').slice(0, 2).join(' '))).toEqual(['score 3', 'score 5', 'score 1']);
  });

  it("says where a seat's stats could not be drawn, keeps the rest of the page, and draws them again with the next view", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Fragile = defineComponent({
      props: { seat: { type: Number, required: true }, compact: { type: Boolean, required: true } },
      setup(props) {
        const seat = useSeat<typeof tally>();
        return () => h('span', { class: 'stat' }, `${seat.view!.data.score[props.seat]!.toFixed(0)}`);
      },
    });
    const host = hostPage();
    const wrapper = table(host, { stats: Fragile });
    host.roster(1);
    showTally(host, 1, { 1: 3 });
    await flushPromises();
    expect(cardStats(wrapper)[0]).toBe('3');
    expect(wrapper.findAll('.side-scroll [role="listitem"]')[1]!.text()).toContain('could not be drawn');
    expect(wrapper.find('[aria-controls="bs-actionbar"]').exists()).toBe(true);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('The stats src/ui/index.ts gives defineUi threw'));
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    expect(cardStats(wrapper)).toEqual(['3', '5']);
  });

  it('tells a component that declares its props by name that the strip is compact', async () => {
    viewport.resize({ width: 390, height: 844 });
    const Untyped = defineComponent({
      props: ['seat', 'compact'],
      setup: (props) => () => h('span', { class: 'stat' }, props.compact === true ? 'compact' : 'full'),
    });
    const host = hostPage();
    const wrapper = table(host, { stats: Untyped });
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    expect(stripStats(wrapper)).toEqual(['compact', 'compact']);
  });

  it('leaves the strip and the cards as names and seats when the game has no stats', async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const wrapper = table(host);
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    expect(wrapper.findAll('.seat-strip .pt').map((token) => token.attributes('style') ?? '')).toEqual(['', '']);
    expect(wrapper.findAll('.seat-strip .pt').map((token) => token.element.childElementCount), 'each token holds only its token and its name').toEqual([2, 2]);
  });
});

// A game's player details: the seat's score and everything the viewer's view holds, so a leak would show.
const PlayerDetails = defineComponent({
  props: { seat: { type: Number, required: true } },
  setup(props) {
    const seat = useSeat<typeof tally>();
    return () => h('p', { class: 'detail' }, `details ${seat.view!.data.score[props.seat]!.toFixed(0)} ${JSON.stringify(seat.view!.data)}`);
  },
});
const cardDetails = (wrapper: VueWrapper) => wrapper.findAll('.side-scroll [role="listitem"]').map((card) => (card.find('.detail').exists() ? card.get('.detail').text().split(' ').slice(0, 2).join(' ') : ''));

describe("a game's player details on the table page", () => {
  it("are drawn in each card of the sidebar and of the phone's drawer, never in the strip", async () => {
    const host = hostPage();
    const wrapper = table(host, { details: PlayerDetails });
    host.roster(1);
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['details 3', 'details 5']);
    viewport.resize({ width: 390, height: 844 });
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['details 3', 'details 5']);
    expect(wrapper.findAll('.seat-strip .pt')).toHaveLength(2);
    expect(wrapper.find('.seat-strip .detail').exists()).toBe(false);
  });

  it("wait for the viewer's own view after the viewer changes, and for a view that holds a seat that joins", async () => {
    const host = hostPage();
    const wrapper = table(host, { details: PlayerDetails });
    host.roster(1);
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['', '']);
    showTally(host, 1, { 1: 3, 2: 5 });
    host.roster(2);
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['', '']);
    showTally(host, 2, { 1: 3, 2: 5 });
    host.roster(2, [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }, { seat: 3, name: 'Wren' }]);
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['details 3', 'details 5', '']);
    expect(wrapper.text()).not.toContain('ivy-secret');
    showTally(host, 2, { 1: 3, 2: 5, 3: 1 });
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['details 3', 'details 5', 'details 1']);
  });

  it('say where they could not be drawn, leave the stats and the board as they are, and are drawn again with the next view', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = hostPage();
    const Board = defineComponent({ render: () => h('p', { class: 'board' }, 'The board') });
    const wrapper = table(host, { board: Board, stats: PlayerStats, details: PlayerDetails });
    host.roster(1);
    showTally(host, 1, { 1: 3 });
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['details 3', '']);
    expect(wrapper.findAll('.side-scroll [role="listitem"]')[1]!.text()).toContain('The details could not be drawn.');
    expect(cardStats(wrapper)[1]).toMatch(/^score /);
    expect(wrapper.find('.board').exists()).toBe(true);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('The details src/ui/index.ts gives defineUi threw'));
    showTally(host, 1, { 1: 3, 2: 5 });
    await flushPromises();
    expect(cardDetails(wrapper)).toEqual(['details 3', 'details 5']);
  });
});

describe("the table page's connection", () => {
  it('says a lost connection in a status that was there before, so a screen reader announces it', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    const status = wrapper.get('[data-testid="bs-stepped-connection"]');
    expect(status.attributes('role')).toBe('status');
    expect(status.text()).toBe('');
    host.receive({ type: 'host_chrome', items: [], connection: 'lost' });
    await flushPromises();
    expect(wrapper.get('[data-testid="bs-stepped-connection"]').element).toBe(status.element);
    expect(status.text()).toBe('Your connection was lost. Reconnecting...');
  });
});

describe("the table page's connection while the phone menu is open", () => {
  it('keeps the connection status where a screen reader still hears it', async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    await wrapper.get('[data-testid="bs-menu-toggle"]').trigger('click');
    host.receive({ type: 'host_chrome', items: [], connection: 'lost' });
    await flushPromises();
    const status = wrapper.get('[data-testid="bs-stepped-connection"]');
    expect(status.text()).toBe('Your connection was lost. Reconnecting...');
    expect(status.element.closest('[inert]')).toBeNull();
  });
});

describe("the end of a world on its page", () => {
  it('says only that the game is over, since a world that ended has no winners to have lost to (#2265)', async () => {
    const frame = connectFrame(() => {}, { world: true });
    const wrapper = mount(TablePage, { props: { frame } });
    mounted.push(wrapper);
    frame.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: [], ending: { winners: [] } });
    await flushPromises();
    expect(wrapper.get('.bs-stepped-page__notice--ending').text()).toBe('The game is over.');
  });
});

describe("the table page's log", () => {
  it('starts on the rail, counting the lines that come, for a game whose sidebar starts collapsed, until the player opens it (#2265)', async () => {
    const host = hostPage();
    const wrapper = table(host, { sidebarStartsCollapsed: true });
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: [], ending: null });
    await flushPromises();
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 1 moved.', 'Seat 2 moved.'], ending: null });
    await flushPromises();
    expect(wrapper.get('.sidebar [aria-controls="bs-stepped-log"]').attributes('aria-label')).toBe('Message log, 2 new');
    await wrapper.get('[aria-label="Expand panel"]').trigger('click');
    expect(wrapper.get('.sidebar section[aria-label="Message log"]').text()).toContain('Seat 2 moved.');
  });

  it('keeps the log in the sidebar', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    expect(wrapper.get('.sidebar [aria-label="Message log"]').text()).toBe('Seat 1 moved.');
  });

  it("shows each seat a line names by its player's name, once, and a seat with no name as it was written (#2264)", async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster(1, [{ seat: 1, name: 'Sam' }, { seat: 2, name: '$& Rook' }, { seat: 12, name: 'Sam' }]);
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ["Seat 2 asks Seat 12 for seat 1's sevens.", 'Round 3: seat 3 won.', 'Seats 1 and 2 drew.'], ending: null });
    await flushPromises();
    const lines = () => wrapper.findAll('[aria-label="Message log"] li').map((line) => line.text());
    expect(lines()).toEqual(['Seats 1 and 2 drew.', 'Round 3: seat 3 won.', "$& Rook asks Sam (seat 12) for Sam (seat 1)'s sevens."]);
    host.roster(1, [{ seat: 1, name: 'Ivy' }, { seat: 3, name: 'Wren' }]);
    await flushPromises();
    expect(lines()).toEqual(['Seats 1 and 2 drew.', 'Round 3: Wren won.', "Seat 2 asks Seat 12 for Ivy's sevens."]);
  });

  it('leaves words a line quotes as the player wrote them (#2264)', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.roster(1);
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 1 told seat 2: "I saved seat 2 a chair."', 'Seat 2 answered “Not seat 1 again”.'], ending: null });
    await flushPromises();
    expect(wrapper.findAll('[aria-label="Message log"] li').map((line) => line.text())).toEqual(['Rook answered “Not seat 1 again”.', 'Ivy told Rook: "I saved seat 2 a chair."']);
  });

  it('lists the newest line first and keeps each line in its own element when another arrives', async () => {
    const host = hostPage();
    const wrapper = table(host);
    const say = async (...log: string[]) => {
      host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log, ending: null });
      await flushPromises();
      return wrapper.findAll('[aria-label="Message log"] li');
    };
    const before = await say('Seat 1 moved.', 'Seat 2 passed.');
    expect(before.map((line) => line.text())).toEqual(['Seat 2 passed.', 'Seat 1 moved.']);
    const after = await say('Seat 1 moved.', 'Seat 2 passed.', 'Seat 1 won.');
    expect(after.map((line) => line.text())).toEqual(['Seat 1 won.', 'Seat 2 passed.', 'Seat 1 moved.']);
    expect(after.slice(1).map((line) => line.element)).toEqual(before.map((line) => line.element));
  });

  it('puts the log behind a button on the collapsed sidebar, counting new lines until it is opened', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    await wrapper.get('[aria-label="Collapse panel"]').trigger('click');
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 1 moved.', 'Seat 2 moved.', 'Seat 1 moved.'], ending: null });
    await flushPromises();
    const opener = () => wrapper.get('.sidebar [aria-controls="bs-stepped-log"]');
    expect(opener().attributes('aria-label')).toBe('Message log, 2 new');
    expect(wrapper.find('section[aria-label="Message log"]').exists()).toBe(false);
    await opener().trigger('click');
    expect(wrapper.get('section[aria-label="Message log"]').text()).toContain('Seat 2 moved.');
    expect(opener().attributes('aria-label')).toBe('Message log');
  });

  it('closes the log opened from the rail on Escape and gives focus back to its button', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    await wrapper.get('[aria-label="Collapse panel"]').trigger('click');
    const opener = wrapper.get<HTMLButtonElement>('.sidebar [aria-controls="bs-stepped-log"]').element;
    opener.focus();
    opener.click();
    await flushPromises();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(escape);
    await flushPromises();
    expect(wrapper.find('section[aria-label="Message log"]').exists()).toBe(false);
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it('closes the open log on Escape from its Log button too', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    await wrapper.get('[aria-label="Collapse panel"]').trigger('click');
    const opener = wrapper.get<HTMLButtonElement>('.sidebar [aria-controls="bs-stepped-log"]').element;
    opener.click();
    await flushPromises();
    opener.focus();
    opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.find('section[aria-label="Message log"]').exists()).toBe(false);
  });

  it('takes no repeat of a held Enter on the Log button or the log, which would flick the log open and shut', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    await wrapper.get('[aria-label="Collapse panel"]').trigger('click');
    const held = () => new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    const onOpener = held();
    wrapper.get('.sidebar [aria-controls="bs-stepped-log"]').element.dispatchEvent(onOpener);
    await wrapper.get('.sidebar [aria-controls="bs-stepped-log"]').trigger('click');
    await flushPromises();
    const onClose = held();
    document.activeElement!.dispatchEvent(onClose);
    expect(document.activeElement!.getAttribute('aria-label')).toBe('Close message log');
    expect([onOpener.defaultPrevented, onClose.defaultPrevented]).toEqual([true, true]);
  });

  it('still counts lines the collapsed sidebar never showed once the screen turns to a phone', async () => {
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    await wrapper.get('[aria-label="Collapse panel"]').trigger('click');
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 1 moved.', 'Seat 2 moved.'], ending: null });
    await flushPromises();
    viewport.resize({ width: 390, height: 844 });
    await flushPromises();
    expect(wrapper.get('[data-testid="bs-menu-toggle"] [data-bs-unread]').text()).toBe('1');
  });

  it('names the drawer for the players and the log it holds', async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    expect(wrapper.get('[data-testid="bs-menu-toggle"]').attributes('aria-label')).toContain('players and log');
  });

  it.each([
    ['takes out a line already read, before one that is not', ['Seat 2 rolled.'], '1'],
    ['takes out a line already read, as another comes', ['Seat 2 rolled.', 'Seat 2 moved.'], '2'],
    ['takes out the line not yet read', ['Seat 1 moved.'], undefined],
  ])('counts only the log lines not yet read when an undo %s', async (_, left, unread) => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    host.roster();
    const wrapper = table(host);
    const show = async (...log: string[]) => {
      host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log, ending: null });
      await flushPromises();
      const badge = wrapper.get('[data-testid="bs-menu-toggle"]').find('[data-bs-unread]');
      return badge.exists() ? badge.text() : undefined;
    };
    expect([await show('Seat 1 moved.'), await show('Seat 1 moved.', 'Seat 2 rolled.')]).toEqual([undefined, '1']);
    expect(await show(...left)).toBe(unread);
  });

  it("counts no line of another viewer's log as new when the page turns to them", async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const wrapper = table(host);
    for (const [viewer, drew] of [[1, 'You drew the Ace.'], [2, 'Seat 1 drew a card.']] as const) {
      host.roster(viewer);
      host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: [drew, 'Seat 2 passed.'], ending: null });
      await flushPromises();
    }
    expect(wrapper.get('[data-testid="bs-menu-toggle"]').find('[data-bs-unread]').exists()).toBe(false);
  });

  it('counts no line read as new when its player changes name', async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    host.roster();
    host.showState();
    const wrapper = table(host);
    await flushPromises();
    host.roster(1, [{ seat: 1, name: 'Wren' }, { seat: 2, name: 'Rook' }]);
    await flushPromises();
    expect(wrapper.get('[data-testid="bs-menu-toggle"]').find('[data-bs-unread]').exists()).toBe(false);
  });

  it('counts log lines that came while the phone menu was shut, and clears them once it opens', async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const wrapper = table(host);
    host.showState();
    await flushPromises();
    const toggle = () => wrapper.get('[data-testid="bs-menu-toggle"]');
    expect(toggle().find('[data-bs-unread]').exists(), 'the log the page opened with is not new').toBe(false);
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 1 moved.', 'Seat 2 moved.', 'Seat 1 moved.'], ending: null });
    await flushPromises();
    expect(toggle().get('[data-bs-unread]').text()).toBe('2');
    await toggle().trigger('click');
    await toggle().trigger('click');
    expect(toggle().find('[data-bs-unread]').exists()).toBe(false);
  });
});

describe('a board playing back the last move', () => {
  // A board that plays back each event until the test ends it, and draws nothing once `broken` is set.
  function playingBoard(open: readonly string[] = []) {
    const ends: (() => void)[] = [];
    const state = { broken: false };
    const board = defineComponent(() => {
      const seat = useSeat();
      seat.onEvent(() => seat.hold('The battle is playing.', new Promise<void>((resolve) => ends.push(resolve)), { open }));
      return () => {
        if (state.broken) throw new Error('no sprite');
        return h('p', seat.view === null ? 'Waiting' : 'Board');
      };
    });
    return { board, ends, state };
  }
  const finished = (host: ReturnType<typeof hostPage>) =>
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, events: [{ type: 'battle' }], eventsId: 7, log: [], ending: { winners: [2] } });

  it('announces the result only once the playback has ended, and tells the host while it plays', async () => {
    const host = hostPage();
    const { board, ends } = playingBoard();
    const wrapper = table(host, { board, handles: ['move', 'endTurn'] });
    finished(host);
    await flushPromises();
    expect(wrapper.find('.bs-stepped-page__notice--ending').exists()).toBe(false);
    expect(host.posted.filter((message) => message.type === 'playback')).toEqual([{ type: 'playback', holding: true, playing: true, eventsId: 7 }]);
    expect(host.posted.filter((message) => message.type === 'game_over_shown')).toEqual([]);
    ends[0]!();
    await flushPromises();
    expect(wrapper.get('.bs-stepped-page__notice--ending').text()).toBe('The game is over. Seat 2 won.');
    expect(host.posted.filter((message) => message.type === 'game_over_shown')).toEqual([{ type: 'game_over_shown' }]);
    expect(host.posted.filter((message) => message.type === 'playback').at(-1)).toEqual({ type: 'playback', holding: false, playing: false, eventsId: 7 });
  });

  it("tells the host a view's events started no playback, so it need not wait", async () => {
    const host = hostPage();
    table(host, { board: defineComponent(() => () => h('p', 'Board')), handles: ['move', 'endTurn'] });
    finished(host);
    await flushPromises();
    expect(host.posted.filter((message) => message.type === 'playback')).toEqual([{ type: 'playback', holding: false, playing: false, eventsId: 7 }]);
  });

  it('tells the host a playback that leaves moves open does not hold its bots, but plays until it ends', async () => {
    const host = hostPage();
    const { board, ends } = playingBoard(['move']);
    table(host, { board, handles: ['move', 'endTurn'] });
    finished(host);
    await flushPromises();
    expect(host.posted.filter((message) => message.type === 'playback')).toEqual([{ type: 'playback', holding: false, playing: true, eventsId: 7 }]);
    ends[0]!();
    await flushPromises();
    expect(host.posted.filter((message) => message.type === 'playback').at(-1)).toEqual({ type: 'playback', holding: false, playing: false, eventsId: 7 });
  });

  it('keeps the log and its unread count as they were when the playback began, through views that come meanwhile, until it ends', async () => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const { board, ends } = playingBoard(['move']);
    const wrapper = table(host, { board, handles: ['move', 'endTurn'] });
    host.showState();
    await flushPromises();
    const unread = () => wrapper.get('[data-testid="bs-menu-toggle"]').find('[data-bs-unread]');
    const battle = ['Seat 1 moved.', 'Seat 2 won the battle.'];
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: battle, events: [{ type: 'battle' }], eventsId: 1, ending: null });
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: [...battle, 'Seat 2 voted for 2x.'], ending: null });
    await flushPromises();
    expect([host.frame.log, unread().exists()]).toEqual([['Seat 1 moved.'], false]);
    ends[0]!();
    await flushPromises();
    expect([host.frame.log, unread().text()]).toEqual([[...battle, 'Seat 2 voted for 2x.'], '2']);
  });

  it.each([1, 2] as const)("shows viewer %i none of another's log while their first view plays back, and counts none of their own as new once it ends (#2272)", async (viewer) => {
    viewport.resize({ width: 390, height: 844 });
    const host = hostPage();
    const { board, ends } = playingBoard();
    const wrapper = table(host, { board, handles: ['move', 'endTurn'] });
    if (viewer === 2) {
      host.roster(1);
      host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['You drew the Ace.'], ending: null });
      await flushPromises();
    }
    host.roster(viewer);
    const dealt = ['You were dealt the King.', 'The game began.'];
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: dealt, events: [{ type: 'battle' }], eventsId: 1, ending: null });
    await flushPromises();
    expect(host.frame.log).toEqual([]);
    ends[0]!();
    await flushPromises();
    expect([host.frame.log, wrapper.get('[data-testid="bs-menu-toggle"]').find('[data-bs-unread]').exists()]).toEqual([dealt, false]);
  });

  it('shows a new viewer the log sent for them, not the one held for the viewer before', async () => {
    const host = hostPage();
    const { board } = playingBoard();
    table(host, { board, handles: ['move', 'endTurn'] });
    host.roster(1);
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 1 drew the Ace.'], events: [{ type: 'battle' }], eventsId: 1, ending: null });
    host.roster(2);
    host.receive({ type: 'game_state', view: { data: {}, derived: {} }, log: ['Seat 1 drew a card.'], ending: null });
    await flushPromises();
    expect(host.frame.log).toEqual(['Ivy drew a card.']);
  });

  it('leaves the panel shut for a move the board does not make that the playback leaves open', async () => {
    const host = hostPage();
    const { board } = playingBoard(['move', 'endTurn']);
    const wrapper = table(host, { board, handles: ['move'] });
    host.receive({ type: 'game_state', view: { ...view(checkers as never, jumpPosition(), 1), offers: choices(checkers as never, jumpPosition())[1] }, events: [{ type: 'battle' }], eventsId: 1, log: [], ending: null });
    await flushPromises();
    expect(panel(wrapper).exists(), 'End turn is not available by the rules, and Move the board makes').toBe(false);
  });

  it('keeps the panel open on the moves the board does not make while their reason says the playback holds them', async () => {
    const host = hostPage();
    const { board } = playingBoard();
    const wrapper = table(host, { board, handles: ['move'] });
    host.receive({ type: 'game_state', view: { ...view(checkers as never, jumpPosition(), 1), offers: choices(checkers as never, jumpPosition())[1] }, events: [{ type: 'battle' }], eventsId: 1, log: [], ending: null });
    await flushPromises();
    expect(panel(wrapper).text()).toContain('The battle is playing.');
  });

  it('ends the playback when the board is replaced, as saving it in dev does', async () => {
    const host = hostPage();
    const { board } = playingBoard();
    const wrapper = table(host, { board, handles: ['move'] });
    finished(host);
    await flushPromises();
    await wrapper.setProps({ ui: { board: defineComponent(() => () => h('p', 'Board')) } });
    await flushPromises();
    expect(wrapper.get('.bs-stepped-page__notice--ending').text()).toBe('The game is over. Seat 2 won.');
  });

  it('ends the playback when the board fails to draw, offering every move in the panel', async () => {
    const host = hostPage();
    const { board, state } = playingBoard();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const wrapper = table(host, { board, handles: ['move', 'endTurn'] });
    host.receive({ type: 'game_state', view: { ...view(checkers as never, jumpPosition(), 1), offers: choices(checkers as never, jumpPosition())[1] }, events: [{ type: 'battle' }], eventsId: 1, log: [], ending: null });
    await flushPromises();
    await actions(wrapper).trigger('click');
    expect(wrapper.text()).toContain('The battle is playing.');
    state.broken = true;
    host.showState();
    await flushPromises();
    expect(wrapper.get('[data-testid="bs-board"] [role="alert"]').text()).toContain('no sprite');
    expect(wrapper.text()).not.toContain('The battle is playing.');
    expect(button(wrapper, 'Move')!.attributes('aria-disabled')).toBe('false');
  });
});
