// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick, type ComponentPublicInstance } from 'vue';
import { mount } from '@vue/test-utils';
import ActionPanel from './ActionPanel.vue';
import { provideSeat, type OptionLabel } from './seat.js';
import { defineSchema, rulesFor, start, value } from '../index.js';
import { shapes, shapesOpening, table } from './table.test-helper.js';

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
    pray: trade('Pray', { group: 'Temple', order: 2 }),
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

async function panelOn<G, T>(game: ReturnType<typeof table<G, T>>, label?: OptionLabel<G>) {
  await game.open();
  const wrapper = mount(
    defineComponent({
      setup() {
        provideSeat(game.seat(1));
        return () => h(ActionPanel, { label });
      },
    }),
    { global: { config: { warnHandler: (message: string, _instance: ComponentPublicInstance | null) => warned.push(message) } } },
  );
  const press = async (text: string) => {
    await wrapper.findAll('button').find((found) => found.text() === text)!.trigger('click');
    await game.settled();
    await nextTick();
  };
  return { game, wrapper, press };
}

const warned: string[] = [];

describe('the action panel', () => {
  it("words each option, and the path so far, as the game's labels say, and shows the value when they say nothing", async () => {
    const label: OptionLabel<typeof shapes> = ({ move, pick, option, view }) => {
      if (move === 'keep' && pick === 'first' && option === 'x') return `Ex, after ${view.data.done.length} moves`;
      if (move === 'walk' && Array.isArray(option)) return `Route ${option.join('')}`;
      return undefined;
    };
    const { game, wrapper, press } = await panelOn(table(shapes, shapesOpening()), label);
    const options = () => wrapper.findAll('.bs-stepped-panel__options > *').map((option) => option.text());
    await press('Keep');
    expect(options()).toEqual(['Ex, after 0 moves', 'y']);
    await press('Ex, after 0 moves');
    expect(options()).toEqual(['Choose 1 to 2', 'x', 'y', 'z', 'Done']);
    await press('Cancel');
    await press('Walk');
    expect(options()).toEqual(['Route n', 'Route ne']);
    await game.seat(1).extend('n');
    await nextTick();
    expect(wrapper.get('.bs-stepped-panel__path').text()).toBe('So far: Route n');
  });

  it('hands the label the path built so far, which is shorter than any option', async () => {
    const label: OptionLabel<typeof hiking> = ({ option }) => (typeof option === 'string' ? undefined : option.length === 1 ? `Starting ${option[0]}` : `${option[0]} then ${option[1]}`);
    const { game, wrapper } = await panelOn(table(hiking, start(hiking, { seed: 'hiking', seats: 1 }).state), label);
    await game.seat(1).extend('n');
    await nextTick();
    expect(wrapper.get('.bs-stepped-panel__path').text()).toBe('So far: Starting n');
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((button) => button.text())).toEqual(['n then e']);
  });

  it('shows every option, even two that read the same, as the options move about', async () => {
    const { game, wrapper, press } = await panelOn(table(sorting, start(sorting, { seed: 'sorting', seats: 1 }).state), ({ option }) => (option === 'a' || option === 'b' ? 'Letter' : undefined));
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

  it("lists each move under its group, in the moves' order, with the move's prompt beside it", async () => {
    const { wrapper } = await panelOn(table(bazaar, start(bazaar, { seed: 'bazaar', seats: 1 }).state));
    const groups = wrapper.findAll('.bs-stepped-panel__group').map((group) => ({
      heading: group.find('h3').exists() ? group.get('h3').text() : null,
      moves: group.findAll('li').map((item) => item.findAll('button, span').map((part) => part.text())),
    }));
    expect(groups).toEqual([
      { heading: null, moves: [['Rest'], ['Wait']] },
      { heading: 'Trade', moves: [['Buy', 'Spend a coin on a good'], ['Sell']] },
      { heading: 'Temple', moves: [['Pray']] },
    ]);
  });

  it('offers a spectator no Undo', async () => {
    const { game, wrapper } = await panel();
    await game.seat(1).show({ data: {}, derived: {} });
    await nextTick();
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual([]);
  });
});
