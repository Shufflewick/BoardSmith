// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick, type ComponentPublicInstance } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { useHideChrome } from '../../ui/composables/hideChrome.js';
import { useMenuCommands } from '../../ui/composables/menuCommands.js';
import ActionPanel from './ActionPanel.vue';
import { createSeat, provideSeat, type Labels, type TableView } from './seat.js';
import { defineSchema, nextPick, choices, rulesFor, start, value, view, type GameRules } from '../index.js';
import type { State } from '../state.js';
import { sent, shapes, shapesOpening, table } from './table.test-helper.js';

const market = rulesFor(defineSchema({ coins: value<number>() }));
const trade = (label: string, extra: { prompt?: string; group?: string; order?: number }) => market.move({ label, who: () => 1, ...extra }).apply(({ draft }) => {
  draft.coins += 1;
});
const bazaar = market.game({
  name: 'Bazaar',
  players: { min: 1, max: 1 },
  setup: () => ({ coins: 0 }),
  moves: {
    rest: trade('Rest', { order: 0 }),
    wait: trade('Wait', { group: '', order: 0 }),
    buy: trade('Buy', { group: 'Trade', prompt: 'Spend a coin on a good', order: 1 }),
    pray: trade('Pray', { group: 'Temple', prompt: 'Ask the gods for a coin', order: 2 }),
    sell: trade('Sell', { group: 'Trade', order: 3 }),
  },
});

async function panel() {
  return panelOn(table(shapes, shapesOpening()));
}

// Options that read the same, and later swap places, as a hand reordered by another seat's move would.
const letters = rulesFor(defineSchema({ shown: value<string[]>(), kept: value<string>() }));
const sorting = letters.game({
  name: 'Sorting',
  players: { min: 1, max: 1 },
  setup: () => ({ shown: ['x', 'a', 'b', 'y'], kept: '' }),
  moves: {
    keep: letters
      .move({ label: 'Keep', who: () => 1 })
      .choose('letter', ({ state }) => state.shown)
      .apply(({ draft, picks }) => {
        draft.kept = picks.letter;
      }),
  },
});

// A path that is one whole option, so a label could take every path for a whole one.
const trail = rulesFor(defineSchema({ walked: value<string>() }));
const hiking = trail.game({
  name: 'Hiking',
  players: { min: 1, max: 1 },
  setup: () => ({ walked: '' }),
  moves: {
    hike: trail
      .move({ label: 'Hike', who: () => 1 })
      .choose('route', () => [['n', 'e'] as const])
      .apply(({ draft, picks }) => {
        draft.walked = picks.route.join('');
      }),
  },
});

// A strike on any of a large board's spaces, which can run to thousands.
const SPACES = Array.from({ length: 100 }, (_, i) => `s${i}`);
const battle = rulesFor(defineSchema({ open: value<string[]>(), struck: value<string>(), marked: value<string[]>() }));
const war = battle.game({
  name: 'War',
  players: { min: 1, max: 1 },
  setup: () => ({ open: SPACES, struck: '', marked: [] }),
  moves: {
    strike: battle
      .move({ label: 'Strike', who: () => 1 })
      .choose('space', ({ state }) => state.open)
      .apply(({ draft, picks }) => {
        draft.struck = picks.space;
      }),
    mark: battle
      .move({ label: 'Mark', who: () => 1 })
      .chooseMany('spaces', () => ({ from: SPACES, min: 1, max: 2 }))
      .apply(({ draft, picks }) => {
        draft.marked = picks.spaces;
      }),
  },
});

// Two number picks in a row, each opening on its own starting value, the second on 0.
const club = rulesFor(defineSchema({ joined: value<string>(), typical: value<number>() }));
const joining = club.game({
  name: 'Joining',
  players: { min: 1, max: 1 },
  setup: () => ({ joined: '', typical: 35 }),
  moves: {
    join: club
      .move({ label: 'Join', who: () => 1 })
      .number('age', ({ state }) => ({ min: 16, max: 65, initial: state.typical }))
      .number('dice', () => ({ min: 0, max: 3, initial: 0 }))
      .check(({ picks }) => (picks.dice === 3 ? 'Three dice is too many.' : true))
      .apply(({ draft, picks }) => {
        draft.joined = `${picks.age} ${picks.dice}`;
      }),
  },
});

// A move whose last pick is free text, and one that takes no picks.
const board = rulesFor(defineSchema({ note: value<string>() }));
const noting = board.game({
  name: 'Noting',
  players: { min: 1, max: 1 },
  setup: () => ({ note: '' }),
  moves: {
    note: board
      .move({ label: 'Note', who: () => 1 })
      .text('note', () => ({ minLength: 0, maxLength: 200 }))
      .apply(({ draft, picks }) => {
        draft.note = picks.note;
      }),
    clear: board.move({ label: 'Clear', who: () => 1 }).apply(({ draft }) => {
      draft.note = '';
    }),
  },
});

// A number pick whose least is half the pot, so not a whole number, and whose starting value, one less than the pot, lies inside it.
const pot = rulesFor(defineSchema({ pot: value<number>(), staked: value<number>() }));
const staking = pot.game({
  name: 'Staking',
  players: { min: 1, max: 1 },
  setup: () => ({ pot: 5, staked: 0 }),
  moves: {
    stake: pot
      .move({ label: 'Stake', who: () => 1 })
      .number('amount', ({ state }) => ({ min: state.pot / 2, max: 10, initial: state.pot - 1 }))
      .apply(({ draft, picks }) => {
        draft.staked = picks.amount;
      }),
  },
});

// A way known to be walled off, listed greyed out among the others, in its place.
const maze = rulesFor(defineSchema({ walls: value<string[]>(), went: value<string>() }));
const walking = maze.game({
  name: 'Walking',
  players: { min: 1, max: 1 },
  setup: () => ({ walls: ['north'], went: '' }),
  moves: {
    walk: maze
      .move({ label: 'Walk', who: () => 1 })
      .choose('way', () => ['north', 'east', 'south'], { when: ({ state, option }) => (state.walls.includes(option) ? `You remember a wall to the ${option}.` : true) })
      .apply(({ draft, picks }) => {
        draft.went = picks.way;
      }),
  },
});

// Each panel is drawn in the document, as focus needs, and taken out after its test.
const mounted: { wrapper: VueWrapper; host: HTMLElement }[] = [];
afterEach(() => {
  for (const { wrapper, host } of mounted.splice(0)) {
    wrapper.unmount();
    host.remove();
  }
});

async function panelOn<G, T>(game: ReturnType<typeof table<G, T>>, labels?: Labels<G>, board?: () => void) {
  await game.open();
  const host = document.body.appendChild(document.createElement('div'));
  const wrapper = mount(
    defineComponent({
      setup() {
        provideSeat(game.seat(1));
        board?.();
        return () => h(ActionPanel, { labels });
      },
    }),
    { attachTo: host, global: { config: { warnHandler: (message: string, _instance: ComponentPublicInstance | null) => warned.push(message) } } },
  );
  mounted.push({ wrapper, host });
  const press = async (text: string) => {
    await wrapper.findAll('button').find((found) => found.text() === text)!.trigger('click');
    await game.settled();
    await nextTick();
  };
  return { game, wrapper, press };
}

const warned: string[] = [];

// A panel on a seat whose table answers picks but cannot be reached to play.
async function unreachablePanel<G>(game: G) {
  const rules = game as unknown as GameRules<unknown>;
  let state = start(rules, { seed: 'unreachable', seats: 1 }).state;
  const seat = createSeat<G>({
    nextPick: async (partial) => sent(nextPick(rules, state, { seat: 1, ...partial })),
    play: () => Promise.reject(new Error('socket closed')),
    undo: () => Promise.reject(new Error('socket closed')),
  });
  const showing = () => seat.show(sent({ ...view(rules, state, 1), offers: choices(rules, state)[1], canUndo: false }) as TableView);
  await showing();
  const host = document.body.appendChild(document.createElement('div'));
  const wrapper = mount(defineComponent({ setup: () => (provideSeat(seat), () => h(ActionPanel)) }), { attachTo: host });
  mounted.push({ wrapper, host });
  // Show the seat the table's state again, changed as given.
  const reshow = (change: (now: State<unknown>) => State<unknown> = (now) => now) => {
    state = change(state);
    return showing();
  };
  return { seat, wrapper, reshow };
}

describe('the action panel', () => {
  it("words each option, and the path so far, as the game's labels say from the view and the picks so far, and shows the value when they say nothing", async () => {
    const labels: Labels<typeof shapes> = {
      option: ({ move, pick, option, picks, view }) => {
        if (move === 'keep' && pick === 'first' && option === 'x') return `Ex, after ${view.data.done.length} moves`;
        if (move === 'keep' && pick === 'more' && option === 'y') return `Y, with ${picks.first}`;
        if (move === 'walk' && Array.isArray(option)) return `Route ${option.join('')}`;
        return undefined;
      },
    };
    const { game, wrapper, press } = await panelOn(table(shapes, shapesOpening()), labels);
    const options = () => wrapper.findAll('.bs-stepped-panel__options > *').map((option) => option.text());
    await press('Keep');
    expect(options()).toEqual(['Ex, after 0 moves', 'y']);
    await press('Ex, after 0 moves');
    expect(wrapper.get('.bs-stepped-panel__limit').text()).toBe('Choose 1 to 2');
    expect(options()).toEqual(['x', 'Y, with x', 'z', 'Done']);
    await press('Cancel');
    await press('Walk');
    expect(options()).toEqual(['Route n', 'Route ne']);
    await game.seat(1).extend('n');
    await nextTick();
    expect(wrapper.get('.bs-stepped-panel__path').text()).toBe('So far: Route n');
  });

  it('hands the label the path built so far, which is shorter than any option', async () => {
    const labels: Labels<typeof hiking> = { option: ({ option }) => (typeof option === 'string' ? undefined : option.length === 1 ? `Starting ${option[0]}` : `${option[0]} then ${option[1]}`) };
    const { game, wrapper } = await panelOn(table(hiking, start(hiking, { seed: 'hiking', seats: 1 }).state), labels);
    await game.seat(1).extend('n');
    await nextTick();
    expect(wrapper.get('.bs-stepped-panel__path').text()).toBe('So far: Starting n');
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((button) => button.text())).toEqual(['n then e']);
  });

  it("words each move and the prompt of its next pick as the game's labels say, from the seat's view and the picks so far", async () => {
    const labels: Labels<typeof shapes> = {
      move: ({ move, view }) => (move === 'keep' ? `Keep, ${view.data.done.length} kept so far` : undefined),
      prompt: ({ move, pick, picks }) => (move === 'keep' && pick === 'more' ? `What goes with ${picks.first}` : undefined),
    };
    const { wrapper, press } = await panelOn(table(shapes, shapesOpening()), labels);
    const prompt = () => wrapper.get('.bs-stepped-panel__prompt').text();
    expect(wrapper.findAll('.bs-stepped-panel__moves button').map((button) => button.text())).toEqual(['Place', 'Walk', 'Keep, 0 kept so far', 'Bid']);
    await press('Keep, 0 kept so far');
    expect(prompt()).toBe('Keep, 0 kept so far: first');
    await press('y');
    expect(prompt()).toBe('Keep, 0 kept so far: What goes with y');
  });

  it("marks each move the game's labels call destructive apart by more than colour: a ring, a glyph, and words a screen reader reads", async () => {
    const { wrapper } = await panelOn(table(shapes, shapesOpening()), { destructive: ['bid'] });
    const button = (name: string) => wrapper.findAll('.bs-stepped-panel__moves button').find((found) => found.text().includes(name))!;
    expect(button('Bid').classes()).toContain('bs-stepped-panel__destructive');
    expect(button('Bid').get('[aria-hidden="true"]').text()).toBe('\u26A0');
    expect(button('Bid').get('.bs-sr-only').text()).toBe('Destructive:');
    expect(button('Place').classes()).not.toContain('bs-stepped-panel__destructive');
    expect(button('Place').text()).toBe('Place');
  });

  it("words the pick being made from the view its picks were made against, until the table has checked them against the new one", async () => {
    const labels: Labels<typeof shapes> = { prompt: ({ pick, picks, view }) => (pick === 'more' ? `With ${picks.first}, after ${view.data.done.length} moves` : undefined) };
    const { game, wrapper, press } = await panelOn(table(shapes, shapesOpening()), labels);
    const prompt = () => wrapper.get('.bs-stepped-panel__prompt').text();
    await press('Keep');
    await press('x');
    const checked = game.set({ ...game.state, data: { done: ['elsewhere'] } });
    await nextTick();
    expect(prompt()).toBe('Keep: With x, after 0 moves');
    await checked;
    await nextTick();
    expect(prompt()).toBe('Keep: With x, after 1 moves');
  });

  it('names a number or text field by the prompt the game words, as the line above it reads', async () => {
    const { wrapper, press } = await panelOn(table(shapes, shapesOpening()), { prompt: ({ pick }) => (pick === 'amount' ? 'How much do you bid?' : undefined) });
    await press('Bid');
    expect(wrapper.get('input[type="number"]').attributes('aria-label')).toBe('How much do you bid?');
  });

  it('shows every option, even two that read the same, as the options move about', async () => {
    const { game, wrapper, press } = await panelOn(table(sorting, start(sorting, { seed: 'sorting', seats: 1 }).state), { option: ({ option }) => (option === 'a' || option === 'b' ? 'Letter' : undefined) });
    await press('Keep');
    warned.length = 0;
    await game.set({ ...game.state, data: { ...game.state.data, shown: ['y', 'b', 'a', 'x'] } });
    await nextTick();
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((button) => button.text())).toEqual(['y', 'Letter', 'Letter', 'x']);
    expect(warned).toEqual([]);
    await press('Letter');
    expect(game.state.data.kept).toBe('b');
  });

  it('sends no number until one is entered', async () => {
    const { game, wrapper, press } = await panel();
    await press('Bid');
    await wrapper.get('form').trigger('submit');
    await game.settled();
    expect(game.state.data.done).toEqual([]);
    await wrapper.get('input[type="number"]').setValue('0');
    await wrapper.get('form').trigger('submit');
    await game.settled();
    expect(game.state.data.done).toEqual(['bid 0']);
  });

  it("opens each number field on its pick's starting value, and keeps what the player typed or cleared when the view refreshes", async () => {
    const { game, wrapper, press } = await panelOn(table(joining, start(joining, { seed: 'joining', seats: 1 }).state));
    const field = () => wrapper.get<HTMLInputElement>('input[type="number"]');
    await press('Join');
    expect(field().element.value).toBe('35');
    await field().setValue('');
    await game.set(game.state);
    await nextTick();
    expect(field().element.value).toBe('');
    await field().setValue('40');
    await wrapper.get('form').trigger('submit');
    await game.settled();
    await nextTick();
    expect(field().element.value).toBe('0');
    await wrapper.get('form').trigger('submit');
    await game.settled();
    expect(game.state.data.joined).toBe('40 0');
  });

  it('keeps the number the rules refused in the field, so the player sees what to change', async () => {
    const { game, wrapper, press } = await panelOn(table(joining, start(joining, { seed: 'joining', seats: 1 }).state));
    const field = () => wrapper.get<HTMLInputElement>('input[type="number"]');
    await press('Join');
    await wrapper.get('form').trigger('submit');
    await game.settled();
    await nextTick();
    await field().setValue('3');
    await wrapper.get('form').trigger('submit');
    await game.settled();
    await nextTick();
    expect(wrapper.get('[role="alert"]').text()).toBe('Three dice is too many.');
    expect(field().element.value).toBe('3');
  });

  it('keeps the number sent in the field when the table cannot be reached, so trying again sends it and not the starting value', async () => {
    const { seat, wrapper } = await unreachablePanel(joining);
    const field = () => wrapper.get<HTMLInputElement>('input[type="number"]');
    await seat.start('join');
    await nextTick();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await field().setValue('2');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(seat.error).toBe('The table could not be reached, so it may not have taken this. Try again.');
    expect(field().element.value).toBe('2');
  });

  it('keeps the number sent in the field when the table cannot be reached and a later view rechecks the pick', async () => {
    const { seat, wrapper, reshow } = await unreachablePanel(joining);
    const field = () => wrapper.get<HTMLInputElement>('input[type="number"]');
    await seat.start('join');
    await nextTick();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await field().setValue('2');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await reshow();
    await flushPromises();
    expect(field().element.value).toBe('2');
  });

  it('keeps the text sent in the field when the table cannot be reached, so the player need not type it again', async () => {
    const { seat, wrapper } = await unreachablePanel(noting);
    const field = () => wrapper.get<HTMLInputElement>('input[type="text"]');
    await seat.start('note');
    await nextTick();
    await field().setValue('Meet at the harbour');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(seat.error).toBe('The table could not be reached, so it may not have taken this. Try again.');
    expect(field().element.value).toBe('Meet at the harbour');
  });

  it('keeps the number sent in the field when the table cannot be reached, even once the game changes its starting value', async () => {
    const { seat, wrapper, reshow } = await unreachablePanel(staking);
    const field = () => wrapper.get<HTMLInputElement>('input[type="number"]');
    await seat.start('stake');
    await nextTick();
    expect(field().element.value).toBe('4');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await reshow((now) => ({ ...now, data: { ...(now.data as object), pot: 6 } }));
    await flushPromises();
    expect(field().element.value).toBe('4');
  });

  it('keeps the text sent in the field when another move also cannot reach the table', async () => {
    const { seat, wrapper } = await unreachablePanel(noting);
    const field = () => wrapper.get<HTMLInputElement>('input[type="text"]');
    await seat.start('note');
    await nextTick();
    await field().setValue('Meet at the harbour');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await seat.start('clear');
    await flushPromises();
    expect(field().element.value).toBe('Meet at the harbour');
  });

  it('closes a move the table could not be reached to play once a later view shows the game moved on, so what was sent is not sent twice', async () => {
    const { seat, wrapper, reshow } = await unreachablePanel(noting);
    await seat.start('note');
    await nextTick();
    await wrapper.get<HTMLInputElement>('input[type="text"]').setValue('Meet at the harbour');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await reshow((now) => ({ ...now, steps: { 1: now.steps[1]! + 1 } }));
    await flushPromises();
    expect(seat.making).toBeNull();
    expect(wrapper.find('form').exists()).toBe(false);
  });

  it('takes a whole number from a range whose least is not whole, starting value and typed alike, when the player presses OK', async () => {
    const { game, wrapper, press } = await panelOn(table(staking, start(staking, { seed: 'staking', seats: 1 }).state));
    const field = () => wrapper.get<HTMLInputElement>('input[type="number"]');
    await press('Stake');
    expect(field().element.checkValidity()).toBe(true);
    await field().setValue('5');
    await press('OK');
    expect(game.state.data.staked).toBe(5);
  });

  it('moves an untouched field to a new starting value when the game changes under the pick, and keeps a typed one', async () => {
    const { game, wrapper, press } = await panelOn(table(joining, start(joining, { seed: 'joining', seats: 1 }).state));
    const field = () => wrapper.get<HTMLInputElement>('input[type="number"]');
    await press('Join');
    await game.set({ ...game.state, data: { ...game.state.data, typical: 40 } });
    await flushPromises();
    expect(field().element.value).toBe('40');
    await field().setValue('50');
    await game.set({ ...game.state, data: { ...game.state.data, typical: 45 } });
    await flushPromises();
    expect(field().element.value).toBe('50');
  });

  it("puts players' names in what the labels say of a seat, and leaves an option's own value as it is (#2264)", async () => {
    const seat = createSeat<typeof shapes>(
      { nextPick: async (partial) => sent(nextPick(shapes, shapesOpening(), { seat: 1, ...partial })), play: () => Promise.reject(new Error('unused')), undo: () => Promise.reject(new Error('unused')) },
      (number) => (number === 2 ? 'Ivy' : undefined),
    );
    await seat.show(sent({ ...view(shapes, shapesOpening(), 1), offers: choices(shapes, shapesOpening())[1] }) as TableView);
    const labels: Labels<typeof shapes> = {
      move: ({ move }) => (move === 'keep' ? 'Keep from Seat 2' : undefined),
      prompt: () => 'What may seat 2 or seat 3 not have?',
      option: ({ option }) => (option === 'x' ? "Seat 2's ex" : undefined),
    };
    const wrapper = mount(defineComponent({ setup: () => (provideSeat(seat), () => h(ActionPanel, { labels })) }));
    await wrapper.findAll('button').find((found) => found.text() === 'Keep from Ivy')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('.bs-stepped-panel__prompt').text()).toBe('Keep from Ivy: What may Ivy or seat 3 not have?');
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((found) => found.text())).toEqual(["Ivy's ex", 'y']);
    wrapper.unmount();
  });

  it("puts players' names in a move's own label, tip and prompt (#2264)", async () => {
    const giving = letters.game({
      name: 'Giving',
      players: { min: 2, max: 2 },
      setup: () => ({ shown: ['x'], kept: '' }),
      moves: { give: letters.move({ label: 'Give to seat 2', prompt: 'Seat 2 keeps it.', who: () => 1 }).choose('letter', ({ state }) => state.shown, { prompt: 'What does Seat 2 get?' }).apply(() => {}) },
    });
    const opening = start(giving, { seed: 'giving', seats: 2 }).state;
    const seat = createSeat<typeof giving>(
      { nextPick: () => Promise.reject(new Error('unused')), play: () => Promise.reject(new Error('unused')), undo: () => Promise.reject(new Error('unused')) },
      () => 'Ivy',
    );
    await seat.show(sent({ ...view(giving, opening, 1), offers: choices(giving, opening)[1] }) as TableView);
    const wrapper = mount(defineComponent({ setup: () => (provideSeat(seat), () => h(ActionPanel)) }), { attachTo: document.body });
    expect(document.body.textContent).toContain('Ivy keeps it.');
    await wrapper.findAll('button').find((found) => found.text() === 'Give to Ivy')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('.bs-stepped-panel__prompt').text()).toBe('Give to Ivy: What does Ivy get?');
    wrapper.unmount();
  });

  it('mounts beside a board that lists menu commands and hides the chrome, with no shell around them (#2265)', async () => {
    const game = table(shapes, shapesOpening());
    const Board = defineComponent({
      setup() {
        useMenuCommands(() => [{ label: 'Centre the map', run: () => {} }]);
        useHideChrome(() => true);
        return () => h('p', 'The board');
      },
    });
    const wrapper = mount(defineComponent({ setup: () => (provideSeat(game.seat(1)), () => [h(Board), h(ActionPanel)]) }));
    expect(wrapper.text()).toContain('The board');
    wrapper.unmount();
  });

  it('greys an option the rules say is unavailable, in its place, reads its reason with it, and shows the reason when it is pressed instead of picking it', async () => {
    const { game, wrapper, press } = await panelOn(table(walking, start(walking, { seed: 'walking', seats: 1 }).state));
    await press('Walk');
    const buttons = () => wrapper.findAll('.bs-stepped-panel__options button');
    expect(buttons().map((button) => [button.text(), button.attributes('aria-disabled')])).toEqual([['north', 'true'], ['east', 'false'], ['south', 'false']]);
    const described = wrapper.get(`#${buttons()[0]!.attributes('aria-describedby')}`);
    expect(described.text()).toBe('You remember a wall to the north.');
    expect(game.seat(1).isTarget('north')).toBe(false);
    await press('north');
    expect(wrapper.get('.bs-stepped-panel__error').text()).toBe('You remember a wall to the north.');
    expect(game.state.data.went).toBe('');
    await press('east');
    expect(game.state.data.went).toBe('east');
  });

  it('ticks only the options marked for a pick of several, not what an earlier pick chose', async () => {
    const { wrapper, press } = await panel();
    await press('Keep');
    await press('x');
    const ticked = () => wrapper.findAll<HTMLInputElement>('input[type="checkbox"]').map((box) => box.element.checked);
    expect(ticked()).toEqual([false, false, false]);
    await wrapper.findAll('input[type="checkbox"]')[2]!.trigger('change');
    expect(ticked()).toEqual([false, false, true]);
  });

  it("offers Undo once the seat has a move to take back, and takes it back", async () => {
    const { game, wrapper, press } = await panel();
    const undoShown = () => wrapper.findAll('button').some((button) => button.text() === 'Undo');
    expect(undoShown()).toBe(false);
    await press('Bid');
    await wrapper.get('input[type="number"]').setValue('4');
    await wrapper.get('form').trigger('submit');
    await game.settled();
    expect(undoShown()).toBe(true);
    await press('Undo');
    expect(game.state.data.done).toEqual([]);
    expect(undoShown()).toBe(false);
  });

  it("lists each move under its group, in the moves' order, with its help behind a \"?\" beside it", async () => {
    const { wrapper } = await panelOn(table(bazaar, start(bazaar, { seed: 'bazaar', seats: 1 }).state));
    const groups = wrapper.findAll('.bs-stepped-panel__group').map((group) => ({
      heading: group.find('h3').exists() ? group.get('h3').text() : null,
      moves: group.findAll('li').map((item) => item.findAll('button, span').map((part) => part.attributes('aria-label') ?? part.text())),
    }));
    expect(groups).toEqual([
      { heading: null, moves: [['Rest'], ['Wait']] },
      { heading: 'Trade', moves: [['Buy', 'Help for Buy'], ['Sell']] },
      { heading: 'Temple', moves: [['Pray', 'Help for Pray']] },
    ]);
  });

  it('shows one help at a time, opened from the keyboard, and puts it away on Escape', async () => {
    const { wrapper } = await panelOn(table(bazaar, start(bazaar, { seed: 'bazaar', seats: 1 }).state));
    const shown = () => [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')].filter((tip) => tip.style.display !== 'none').map((tip) => tip.textContent?.trim());
    const pressKeyOn = (label: string) => wrapper.get(`button[aria-label="${label}"]`).trigger('click', { detail: 0 });
    expect(shown()).toEqual([]);
    const described = wrapper.get('button[aria-label="Help for Buy"]').attributes('aria-describedby');
    expect(document.getElementById(described!)?.textContent, 'a screen reader reads the help when its "?" takes focus, before it opens').toBe('Spend a coin on a good');
    await pressKeyOn('Help for Buy');
    expect(shown()).toEqual(['Spend a coin on a good']);
    await pressKeyOn('Help for Pray');
    expect(shown()).toEqual(['Ask the gods for a coin']);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(shown()).toEqual([]);
  });

  it('offers a spectator no Undo', async () => {
    const { game, wrapper } = await panel();
    await game.seat(1).show({ data: {}, derived: {} });
    await nextTick();
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual([]);
  });

  describe('on a pick with very many options', () => {
    const warTable = () => table(war, start(war, { seed: 'war', seats: 1 }).state);
    const buttons = (wrapper: Awaited<ReturnType<typeof panelOn>>['wrapper']) => wrapper.findAll('.bs-stepped-panel__options button').map((button) => button.text());

    it('draws only the first of them, and finds any other by what is typed', async () => {
      const { game, wrapper, press } = await panelOn(warTable(), { option: ({ option }) => (option === 's57' ? 'The Ford' : undefined) });
      await press('Strike');
      expect(buttons(wrapper)).toEqual([...SPACES.slice(0, 24), 'Show more']);
      expect(wrapper.get('.bs-stepped-panel__count').text()).toBe('Showing 24 of 100. Type to narrow the list.');
      await wrapper.get('input[type="search"]').setValue('FORD');
      expect(buttons(wrapper)).toEqual(['The Ford']);
      await wrapper.get('input[type="search"]').setValue('s9');
      expect(buttons(wrapper)).toEqual(['s9', 's90', 's91', 's92', 's93', 's94', 's95', 's96', 's97', 's98', 's99']);
      await press('s97');
      expect(game.state.data.struck).toBe('s97');
    });

    it('says when nothing matches, and narrows a pick of several the same way', async () => {
      const { game, wrapper, press } = await panelOn(warTable());
      await press('Mark');
      await wrapper.get('input[type="search"]').setValue('nowhere');
      expect(wrapper.findAll('input[type="checkbox"]')).toEqual([]);
      expect(wrapper.get('.bs-stepped-panel__count').text()).toBe('No option matches "nowhere".');
      await wrapper.get('input[type="search"]').setValue('s42');
      await wrapper.get('input[type="checkbox"]').trigger('change');
      await press('Done');
      expect(game.state.data.marked).toEqual(['s42']);
    });

    it('lists every option again once the pick shrinks below the cap, whatever was typed', async () => {
      const { game, wrapper, press } = await panelOn(warTable());
      await press('Strike');
      await wrapper.get('input[type="search"]').setValue('nowhere');
      await game.set({ ...game.state, data: { ...game.state.data, open: ['s1', 's2'] } });
      await nextTick();
      expect(buttons(wrapper)).toEqual(['s1', 's2']);
    });

    it('lists the marks made on the board, ticked, ahead of the rest', async () => {
      const { game, wrapper, press } = await panelOn(warTable());
      await press('Mark');
      await game.seat(1).pick('s77');
      await nextTick();
      const boxes = wrapper.findAll<HTMLInputElement>('label');
      expect(boxes.slice(0, 2).map((box) => [box.text(), box.get('input').element.checked])).toEqual([['s77', true], ['s0', false]]);
      await boxes[0]!.get('input').trigger('change');
      expect(game.seat(1).isMarked('s77')).toBe(false);
    });

    it('puts what reads exactly as typed first, then what starts with it', async () => {
      const { game, wrapper, press } = await panelOn(warTable(), { option: ({ option }) => (typeof option === 'string' ? option.slice(1) : undefined) });
      await game.set({ ...game.state, data: { ...game.state.data, open: [...SPACES].reverse() } });
      await press('Strike');
      await wrapper.get('input[type="search"]').setValue('1');
      expect(buttons(wrapper).slice(0, 4)).toEqual(['1', '19', '18', '17']);
    });

    it('shows more of the options that read alike, until every one has been shown', async () => {
      const { game, wrapper, press } = await panelOn(warTable(), { option: () => 'Space' });
      await press('Strike');
      await wrapper.get('input[type="search"]').setValue('space');
      expect(buttons(wrapper)).toHaveLength(25);
      for (const _ of [1, 2, 3, 4]) await press('Show more');
      expect(buttons(wrapper)).toHaveLength(100);
      await wrapper.findAll('.bs-stepped-panel__options button').at(-1)!.trigger('click');
      await game.settled();
      expect(game.state.data.struck).toBe('s99');
    });

    it('hands the pick to a board that listens, which hears the move being made', async () => {
      const heard: string[] = [];
      const tabled = warTable();
      const { press } = await panelOn(tabled, undefined, () => {
        tabled.seat(1).onHanded((making) => heard.push(`${making.move} ${making.next.name}`));
      });
      await press('Strike');
      await press('Choose on the board');
      expect(heard).toEqual(['strike space']);
    });

    it('keeps the hand-off while another part of the board still listens with the same function', async () => {
      const tabled = warTable();
      const heard: string[] = [];
      const focus = (making: { move: string }) => heard.push(making.move);
      const { press } = await panelOn(tabled, undefined, () => {
        tabled.seat(1).onHanded(focus);
        const stop = tabled.seat(1).onHanded(focus);
        stop();
      });
      await press('Strike');
      await press('Choose on the board');
      expect(heard).toEqual(['strike']);
    });

    it('offers no hand-off when no board listens', async () => {
      const { wrapper, press } = await panelOn(warTable());
      await press('Strike');
      expect(wrapper.findAll('button').map((button) => button.text())).not.toContain('Choose on the board');
    });
  });

  describe('keyboard focus', () => {
    // A move that leaves its seat nothing more to do while the other seat plays on, and one it may take back.
    const ending = rulesFor(defineSchema({ over: value<boolean>() }));
    const finale = ending.game({
      name: 'Finale',
      players: { min: 2, max: 2 },
      setup: () => ({ over: false }),
      moves: {
        finish: ending
          .move({ label: 'Finish', who: ({ over }) => (over ? [] : 1) })
          .choose('how', () => ['now'])
          .apply(({ draft }) => {
            draft.over = true;
          }),
        wait: ending.move({ label: 'Wait', who: () => 2 }).apply(() => {}),
      },
    });
    type Found = { game: { settled(): Promise<unknown> }; wrapper: VueWrapper };
    const buttonOf = (found: Found, text: string) => found.wrapper.findAll('button').find((one) => one.text() === text)!.element as HTMLButtonElement;
    const settle = async (found: Found) => {
      await found.game.settled();
      await nextTick();
    };
    const pressFocused = async (found: Found, text: string) => {
      const button = buttonOf(found, text);
      button.focus();
      button.click();
      await settle(found);
    };
    const focused = () => (document.activeElement as HTMLElement).textContent?.trim();

    it("moves to the next pick's first control, then to the move list once the move is made", async () => {
      const found = await panel();
      await pressFocused(found, 'Keep');
      expect(focused()).toBe('x');
      await pressFocused(found, 'x');
      expect(document.activeElement).toBe(found.wrapper.find('input[type="checkbox"]').element);
      await pressFocused(found, 'Cancel');
      expect(focused()).toBe('Place');
      await pressFocused(found, 'Place');
      await pressFocused(found, '3 → 4');
      expect(focused()).toBe('Place');
      expect(found.game.state.data.done).toEqual(['place [3,4]']);
    });

    it('rests on the panel, not on Undo, when the move leaves the seat no move, and goes to the move list when one comes back', async () => {
      const found = await panelOn(table(finale, start(finale, { seed: 'finale', seats: 2 }).state));
      await pressFocused(found, 'Finish');
      await pressFocused(found, 'now');
      expect(document.activeElement).toBe(found.wrapper.get('.bs-stepped-panel').element);
      await found.game.set(start(finale, { seed: 'finale', seats: 2 }).state);
      await nextTick();
      expect(focused()).toBe('Finish');
    });

    it('stays on the option it was on when the options move about', async () => {
      const found = await panelOn(table(sorting, start(sorting, { seed: 'sorting', seats: 1 }).state));
      await pressFocused(found, 'Keep');
      buttonOf(found, 'b').focus();
      await found.game.set({ ...found.game.state, data: { ...found.game.state.data, shown: ['y', 'x', 'b', 'a'] } });
      await nextTick();
      expect(focused()).toBe('b');
    });

    it('goes to the first option when the last Show more is pressed', async () => {
      const found = await panelOn(table(war, start(war, { seed: 'war', seats: 1 }).state));
      await pressFocused(found, 'Strike');
      for (const _ of [1, 2, 3]) await pressFocused(found, 'Show more');
      await pressFocused(found, 'Show more');
      expect(document.activeElement).toBe(found.wrapper.get('input[type="search"]').element);
    });

    it('stays where the board put it', async () => {
      const found = await panel();
      const board = document.body.appendChild(document.createElement('button'));
      await pressFocused(found, 'Keep');
      board.focus();
      await found.game.seat(1).pick('x');
      await settle(found);
      expect(document.activeElement).toBe(board);
      board.remove();
    });

    it('is left alone after a tap or a click, which may not want a keyboard on screen', async () => {
      const found = await panelOn(table(war, start(war, { seed: 'war', seats: 1 }).state));
      const strike = buttonOf(found, 'Strike');
      strike.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      strike.focus();
      strike.click();
      await settle(found);
      expect(document.activeElement).toBe(document.body);
    });

    it('takes no repeat of a held Enter, which would make each next pick in turn', async () => {
      const { wrapper } = await panel();
      const first = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
      wrapper.get('button').element.dispatchEvent(first);
      wrapper.get('button').element.dispatchEvent(held);
      expect([first.defaultPrevented, held.defaultPrevented]).toEqual([false, true]);
    });
  });
});
