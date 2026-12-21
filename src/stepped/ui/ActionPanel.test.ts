// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import ActionPanel from './ActionPanel.vue';
import { provideSeat } from './seat.js';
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

async function panelOn<G, T>(game: ReturnType<typeof table<G, T>>) {
  await game.open();
  const wrapper = mount(
    defineComponent({
      setup() {
        provideSeat(game.seat(1));
        return () => h(ActionPanel);
      },
    }),
  );
  const press = async (text: string) => {
    await wrapper.findAll('button').find((found) => found.text() === text)!.trigger('click');
    await game.settled();
    await nextTick();
  };
  return { game, wrapper, press };
}

describe('the action panel', () => {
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
