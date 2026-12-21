// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import ActionPanel from './ActionPanel.vue';
import { provideSeat } from './seat.js';
import { shapes, shapesOpening, table } from './table.test-helper.js';

async function panel() {
  const game = table(shapes, shapesOpening());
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

  it('offers a spectator no Undo', async () => {
    const { game, wrapper } = await panel();
    await game.seat(1).show({ data: {}, derived: {} });
    await nextTick();
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual([]);
  });
});
