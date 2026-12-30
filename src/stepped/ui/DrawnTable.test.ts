// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { choices, defineSchema, nextPick, perSeat, piece, play, rulesFor, squareGrid, standardCard, suitNames, value, view, zone, type GameRules, type State } from '../index.js';
import { table as testTable } from '../testing.js';
import { posted, readFromHost, type FromHost } from '../../ui/host/format.js';
import { fakeViewport } from '../../ui/composables/fake-viewport.test-helper.js';
import type { AnyTableUi } from '../../ui/define-ui.js';
import { connectFrame } from './frame.js';
import TablePage from './TablePage.vue';
import { sent } from './table.test-helper.js';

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
});

// The page one seat gets, over the host's real messages, answered by the game's own rules.
async function pageOf(game: unknown, data: unknown, { seat = 1, seats = 2, ui = {}, stateView = false }: { seat?: number | 'spectator'; seats?: number; ui?: AnyTableUi; stateView?: boolean } = {}) {
  const rules = game as GameRules<unknown>;
  let state: State<unknown> = testTable(rules, { seats, data } as never).state;
  let answers = true;
  const played: object[] = [];
  const frame = connectFrame((message) => {
    if (message.type !== 'request') return;
    if (!answers) return;
    const { requestId } = message;
    const reply = (result: Extract<FromHost, { type: 'answer' }>['result']) => queueMicrotask(() => receive({ type: 'answer', requestId, result }));
    if (message.op === 'nextPick') return reply(nextPick(rules, state, { seat: seat as number, ...message.payload }));
    if (message.op !== 'play') return reply({ ok: false, reason: 'No undo here.' });
    const done = play(rules, state, { seat: seat as number, ...message.payload });
    if (!done.ok) return reply(done);
    played.push({ move: message.payload.move, picks: message.payload.picks });
    state = done.state;
    show();
    reply({ ok: true });
  });
  const receive = (message: object) => frame.receive(readFromHost(sent(posted(message as FromHost)))!);
  const show = () => receive({ type: 'game_state', view: { ...(view(rules, state as never, seat as never) as object), ...(seat === 'spectator' ? {} : { offers: choices(rules, state)[seat], canUndo: false }) }, log: [], ending: null });
  const wrapper = mount(TablePage, { props: { frame, ui, stateView }, attachTo: document.body });
  mounted.push(wrapper);
  receive({ type: 'roster', viewer: seat, players: ['Ana', 'Ben', 'Cy', 'Dee', 'Eli', 'Fay'].slice(0, seats).map((name, i) => ({ seat: i + 1, name })) });
  show();
  await flushPromises();
  const board = () => wrapper.get('.bs-table');
  const press = async (label: string) => {
    const found = board().findAll('button').find((one) => (one.attributes('aria-label') ?? one.text()) === label);
    if (found === undefined) throw new Error(`The table has no button ${label}: ${board().findAll('button').map((one) => one.attributes('aria-label') ?? one.text()).join(' | ')}`);
    await found.trigger('click');
    await flushPromises();
  };
  return {
    wrapper,
    board,
    press,
    played,
    unanswered: () => { answers = false; },
    // Another seat's move: the table stands at new data, one step on.
    showWith: (next: unknown) => {
      const at = testTable(rules, { seats, data: next } as never).state;
      state = { ...at, steps: Object.fromEntries(Object.entries(state.steps).map(([one, step]) => [one, step + 1])) } as State<unknown>;
      show();
    },
    lit: () => board().findAll('[data-lit]').map((one) => one.attributes('aria-label') ?? one.text()),
    moves: () => board().findAll('.bs-table__moves button').map((one) => one.text()),
    panel: () => wrapper.find('#bs-actionbar'),
    openPanel: () => wrapper.get('.sidebar [aria-controls="bs-actionbar"]').trigger('click'),
    options: () => wrapper.findAll('#bs-actionbar .bs-stepped-panel__options button').map((one) => one.text()),
  };
}

const eights = defineSchema({
  stock: zone(standardCard, { see: 'nobody', kind: 'deck' }),
  hands: perSeat(zone(standardCard, { kind: 'hand' }), { see: 'owner' }),
  discard: zone(standardCard, { kind: 'pile', top: 'top' }),
  top: value<string>(),
  suit: value<string>(),
  scores: perSeat(value<number>({ kind: 'score' })),
  turn: value<number>(),
});
const eightRules = rulesFor(eights);
const inHand = (eight: boolean) => ({ state, seat }: { state: { hands: Readonly<Record<number, Readonly<Record<string, { rank: number }>>>> }; seat: number }) => Object.entries(state.hands[seat]!).filter(([, { rank }]) => (rank === 8) === eight).map(([id]) => id);
const play1 = eightRules.move({ label: 'Play a card', who: ({ turn }) => turn }).choose('card', inHand(false), { prompt: 'Choose a card', zone: 'hands' }).apply(({ draft, seat, picks }) => {
  draft.discard[picks.card] = draft.hands[seat]![picks.card]!;
  delete draft.hands[seat]![picks.card];
  draft.top = picks.card;
});
const play8 = eightRules
  .move({ label: 'Play an eight', who: ({ turn }) => turn, when: (context) => inHand(true)(context).length > 0 || 'You hold no eight' })
  .choose('card', inHand(true), { zone: 'hands' })
  .choose('suit', () => Object.values(suitNames), 'Name a suit')
  .apply(({ draft, picks }) => { draft.suit = picks.suit; });
const draw = eightRules.move({ label: 'Draw a card', who: ({ turn }) => turn }).apply(({ draft }) => { draft.turn = 2; });
const cards = eightRules.game({ name: 'Eights', players: { min: 2, max: 6 }, setup: () => ({}) as never, moves: { play1, play8, draw } });
const cardsAt = {
  stock: { 1: { rank: 2, suit: 'H' }, 2: { rank: 3, suit: 'H' } },
  hands: { 1: { 5: { rank: 5, suit: 'H' }, 8: { rank: 8, suit: 'C' } }, 2: { 9: { rank: 12, suit: 'S' }, 10: { rank: 1, suit: 'C' }, 12: { rank: 9, suit: 'C' } } },
  discard: { 11: { rank: 13, suit: 'D' }, 4: { rank: 4, suit: 'D' } },
  top: '11',
  suit: 'diamonds',
  scores: { 1: 3, 2: 8 },
  turn: 1,
};

const men = defineSchema({ men: zone(piece({ seat: value<number>(), at: value<string>() }, { name: () => 'Man' }), { kind: 'grid', board: squareGrid(3, 3), at: 'at', owner: 'seat' }), turn: value<number>() });
const menRules = rulesFor(men);
const step = menRules
  .move({ label: 'Step', who: () => 1 })
  .choose('man', ({ state }) => Object.keys(state.men).filter((id) => state.men[id]!.seat === 1), { prompt: 'Which man?', zone: 'men' })
  .choose('path', () => [['a2'], ['a2', 'a3'], ['b1', 'c1']], { prompt: 'Where to?', zone: 'men' })
  .apply(({ draft, picks }) => { draft.men[picks.man]!.at = picks.path.at(-1)!; });
const grid = menRules.game({ name: 'Men', players: { min: 2, max: 2 }, setup: () => ({}) as never, moves: { step } });
const gridAt = { men: { 1: { seat: 1, at: 'a1' }, 2: { seat: 2, at: 'c3' } }, turn: 1 };

describe('a table drawn from the rules alone', () => {
  it('shows this seat’s cards by name, the others’ counts by player, the deck’s count and the pile’s top card, with no JSON and the Action Panel closed', async () => {
    const page = await pageOf(cards, cardsAt);
    const words = page.board().text();
    for (const shown of ['5 of hearts', '8 of clubs', 'King of diamonds', 'Suit', 'diamonds', 'Ben']) expect(words).toContain(shown);
    expect(page.board().find('[aria-label="Ben: Hand, 3 face down"]').exists()).toBe(true);
    expect(page.board().find('[aria-label="Stock, 2 face down"]').exists()).toBe(true);
    expect(page.wrapper.text()).not.toMatch(/[{}[\]"]/);
    expect(page.panel().exists()).toBe(false);
  });

  it('lights what may be played, plays it on a press, and words it as the Action Panel does', async () => {
    const page = await pageOf(cards, cardsAt);
    expect(page.lit()).toEqual(['5 of hearts', '8 of clubs']);
    await page.openPanel();
    await page.wrapper.findAll('#bs-actionbar button').find((one) => one.text() === 'Play a card')!.trigger('click');
    await flushPromises();
    expect(page.options()).toEqual(['5 of hearts']);
    expect(page.lit()).toEqual(['5 of hearts']);
    await page.press('5 of hearts');
    expect(page.played).toEqual([{ move: 'play1', picks: { card: '5' } }]);
    expect(page.board().get('.bs-table__middle').text()).toContain('5 of hearts');
  });

  it('offers on the table a move no piece starts, and a pick no zone holds, so the game needs no panel', async () => {
    const page = await pageOf(cards, cardsAt);
    expect(page.moves()).toEqual(['Draw a card']);
    await page.press('8 of clubs');
    expect(page.board().get('.bs-table__moves').text()).toContain('Play an eight: Name a suit');
    await page.press('spades');
    expect(page.played).toEqual([{ move: 'play8', picks: { card: '8', suit: 'spades' } }]);
    await page.press('Draw a card');
    expect(page.moves()).toEqual([]);
    expect(page.lit()).toEqual([]);
  });

  it('gives a spectator every player and nothing to press', async () => {
    const page = await pageOf(cards, cardsAt, { seat: 'spectator' });
    expect(page.board().text()).not.toContain('5 of hearts');
    expect(page.board().findAll('.bs-table__place').map((one) => one.get('h3').text())).toEqual(['Ana', 'Ben']);
    expect(page.board().findAll('button')).toEqual([]);
  });

  it('seats the others around the table in turn order from this seat', async () => {
    const hands = Object.fromEntries([1, 2, 3, 4, 5].map((seat) => [seat, {}]));
    const page = await pageOf(cards, { ...cardsAt, hands, scores: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } }, { seat: 3, seats: 5 });
    expect(page.board().findAll('.bs-table__place').map((one) => one.get('h3').text())).toEqual(['Dee', 'Eli', 'Ana', 'Ben']);
  });

  it('draws a grid, picks a piece on it and builds a path cell by cell', async () => {
    const page = await pageOf(grid, gridAt);
    expect(page.board().findAll('.bs-table__cell')).toHaveLength(9);
    expect(page.board().find('[aria-label="Man at c3 (Ben)"]').exists()).toBe(true);
    expect(page.lit()).toEqual(['Man at a1']);
    await page.press('Man at a1');
    expect(page.lit()).toEqual(['a2', 'b1']);
    await page.press('a2');
    expect(page.lit()).toEqual(['a3', 'a2']);
    await page.press('a3');
    expect(page.played).toEqual([{ move: 'step', picks: { man: '1', path: ['a2', 'a3'] } }]);
  });

  it('lists as buttons two moves one piece could start, then lights the one chosen', async () => {
    const twice = rulesFor(eights);
    const discarding = (label: string) => twice.move({ label, who: () => 1 }).choose('card', ({ state, seat }) => Object.keys(state.hands[seat]!), { zone: 'hands' }).apply(() => {});
    const page = await pageOf(twice.game({ name: 'Twice', players: { min: 2, max: 2 }, setup: () => ({}) as never, moves: { burn: discarding('Burn'), keep: discarding('Keep') } }), cardsAt);
    expect(page.moves()).toEqual(['Burn', 'Keep']);
    expect(page.lit()).toEqual([]);
    await page.press('Keep');
    expect(page.lit()).toEqual(['5 of hearts', '8 of clubs']);
    await page.press('8 of clubs');
    expect(page.played).toEqual([{ move: 'keep', picks: { card: '8' } }]);
  });

  it('marks several pieces and sends them with Done', async () => {
    const several = rulesFor(eights);
    const pair = several.move({ label: 'Discard two', who: () => 1 }).chooseMany('cards', ({ state, seat }) => ({ from: Object.keys(state.hands[seat]!), min: 2, max: 2 }), { prompt: 'Which two?', zone: 'hands' }).apply(() => {});
    const page = await pageOf(several.game({ name: 'Pair', players: { min: 2, max: 2 }, setup: () => ({}) as never, moves: { pair } }), cardsAt);
    await page.press('5 of hearts');
    expect(page.board().get('.bs-table__moves').text()).toContain('Choose 2');
    expect(page.board().findAll('[aria-pressed="true"]').map((one) => one.text())).toEqual(['5 of hearts']);
    await page.press('8 of clubs');
    await page.press('Done');
    expect(page.played).toEqual([{ move: 'pair', picks: { cards: ['5', '8'] } }]);
  });

  it('offers a pick that may be empty as a button, so nothing at all can be chosen', async () => {
    const some = rulesFor(eights);
    const discard = some.move({ label: 'Discard any', who: () => 1 }).chooseMany('cards', ({ state, seat }) => ({ from: Object.keys(state.hands[seat]!), min: 0, max: 2 }), { zone: 'hands' }).apply(() => {});
    const page = await pageOf(some.game({ name: 'Some', players: { min: 2, max: 2 }, setup: () => ({}) as never, moves: { discard } }), cardsAt);
    expect(page.moves()).toEqual(['Discard any']);
    await page.press('Discard any');
    await page.press('Done');
    expect(page.played).toEqual([{ move: 'discard', picks: { cards: [] } }]);
  });

  it('marks a destructive move as the Action Panel does, and never starts one from a press on a piece', async () => {
    const page = await pageOf(cards, cardsAt, { ui: { labels: { destructive: ['draw', 'play8'] } } });
    const marked = page.board().findAll('.bs-stepped-panel__destructive');
    expect(marked.map((one) => one.text())).toEqual(['⚠Destructive: Play an eight', '⚠Destructive: Draw a card']);
    expect(page.lit()).toEqual(['5 of hearts']);
  });

  it('keeps an option’s name while the table checks it against a view without its piece', async () => {
    const market = rulesFor(eights);
    const buy = market.move({ label: 'Buy', who: () => 1 }).choose('card', ({ state }) => Object.keys(state.discard), { zone: 'discard' }).apply(() => {});
    const page = await pageOf(market.game({ name: 'Market', players: { min: 2, max: 2 }, setup: () => ({}) as never, moves: { buy } }), cardsAt);
    await page.openPanel();
    await page.wrapper.findAll('#bs-actionbar button').find((one) => one.text() === 'Buy')!.trigger('click');
    const before = page.options();
    page.unanswered();
    page.showWith({ ...cardsAt, discard: {} });
    await flushPromises();
    expect(page.options()).toEqual(before);
    expect(before.join()).toContain('King of diamonds');
  });

  it('marks no two kinds of piece alike on a grid, and keeps their numbers whole', async () => {
    const chess = rulesFor(defineSchema({ men: zone(piece({ is: value<string>() }, { name: ({ is }) => is }), { kind: 'grid', board: squareGrid(3, 3) }) }));
    const wait = chess.move({ label: 'Wait', who: () => 1 }).apply(() => {});
    const names = ['King', 'Knight', 'Ship 1', 'Ship 10', 'K', 'Ox'];
    const page = await pageOf(chess.game({ name: 'Chess', players: { min: 1, max: 1 }, setup: () => ({}) as never, moves: { wait } }), { men: Object.fromEntries(names.map((is, i) => [`${'abc'[i % 3]}${1 + Math.floor(i / 3)}`, { is }])) }, { seats: 1 });
    const marks = page.board().findAll('.bs-table__man').map((one) => [one.attributes('aria-label')!.split(' at ')[0], one.text()]);
    expect(Object.fromEntries(marks)).toEqual({ King: 'KI', Knight: 'KN', 'Ship 1': 'S1', 'Ship 10': 'S10', K: 'K', Ox: 'Ox' });
  });

  it('does not take a seat’s number for the card with that id', async () => {
    const aimed = rulesFor(eights);
    const rob = aimed.move({ label: 'Rob', who: () => 1 }).choose('player', ({ state }) => Object.keys(state.hands), 'Whom?').apply(() => {});
    const page = await pageOf(aimed.game({ name: 'Rob', players: { min: 2, max: 2 }, setup: () => ({}) as never, moves: { rob } }), { ...cardsAt, hands: { 1: { 2: { rank: 5, suit: 'H' } }, 2: {} } });
    expect(page.lit()).toEqual([]);
    await page.press('Rob');
    expect(page.lit()).toEqual([]);
    expect(page.board().findAll('.bs-stepped-panel__options button').map((one) => one.text())).toEqual(['1', '2']);
  });

  it('moves the keyboard on to what the next pick offers when the piece it was on leaves the hand', async () => {
    const page = await pageOf(cards, cardsAt);
    const eight = page.board().findAll('button').find((one) => one.text() === '8 of clubs')!;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    (eight.element as HTMLElement).focus();
    await eight.trigger('click');
    await flushPromises();
    expect(document.activeElement?.textContent?.trim()).toBe('hearts');
  });

  it('stands in for a board that broke, with every move in the panel', async () => {
    const broken = defineComponent({ setup: () => { throw new Error('No such texture.'); } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = await pageOf(cards, cardsAt, { ui: { board: broken, handles: ['play1', 'play8', 'draw'] } });
    expect(page.wrapper.get('[role="alert"]').text()).toContain('No such texture.');
    expect(page.lit()).toEqual(['5 of hearts', '8 of clubs']);
    expect(page.panel().exists()).toBe(true);
  });

  it('shows the state as fields, with the panel open, when dev asks for the state', async () => {
    const page = await pageOf(cards, cardsAt, { stateView: true });
    expect(page.wrapper.find('.bs-table').exists()).toBe(false);
    expect(page.wrapper.get('[aria-label="Game state"]').text()).toContain('Suit');
    expect(page.panel().exists()).toBe(true);
  });
});

describe('a game with no kinds and no board', () => {
  it('shows its fields as words, with the Action Panel open on every move', async () => {
    const bare = rulesFor(defineSchema({ stones: value<number>(), playerAt: perSeat(value<string>(), { see: 'owner' }), hidden: perSeat(zone(standardCard), { see: 'owner' }), open: value<boolean>(), row: value<{ kind: string; costs: number[] }[]>(), none: value<string | null>() }));
    const take = bare.move({ label: 'Take', who: () => 1 }).apply(() => {});
    const page = await pageOf(bare.game({ name: 'Bare', players: { min: 2, max: 2 }, setup: () => ({}) as never, moves: { take } }), { stones: 15, playerAt: { 1: 'mill', 2: 'square' }, hidden: { 1: { 3: { rank: 4, suit: 'S' } }, 2: { 4: { rank: 5, suit: 'S' } } }, open: true, row: [{ kind: 'well', costs: [1, 2] }], none: null });
    const state = page.wrapper.get('[aria-label="Game state"]').text().replace(/\s+/g, ' ');
    for (const words of ['Stones', '15', 'Player at', 'mill', 'Seat 2', '1 face down', 'Rank 4, Suit S', 'yes', 'Kind well, Costs 1 and 2', 'none']) expect(state).toContain(words);
    expect(page.wrapper.text()).not.toMatch(/[{}[\]"]/);
    expect(page.panel().exists()).toBe(true);
  });
});
