// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defineComponent, h, KeepAlive, nextTick, ref, shallowRef } from 'vue';
import { mount } from '@vue/test-utils';
import type { GameRules } from '../../stepped/index.js';
import { notes, WANDERERS } from '../../stepped/examples/notes.js';
import DevDebugPanel from './DevDebugPanel.vue';
import { createDevTable } from './stepped-dev-table.js';

describe("the dev bar's Debug panel over a world, whose host works out only the seats somebody looks at (#2267)", () => {
  const world = createDevTable(notes as unknown as GameRules<unknown>, { seats: WANDERERS, seed: 'dev', options: {}, carried: null, bots: [] });

  function opened() {
    const open = ref(true);
    const table = shallowRef(world.shown([1]));
    const failed = ref(false);
    const asked: (readonly number[])[] = [];
    const bar = mount(defineComponent(() => () => h(KeepAlive, () => (open.value ? h(DevDebugPanel, { table: table.value, failed: failed.value, onInspect: (seats: readonly number[]) => asked.push(seats) }) : null))));
    const tab = (name: string) => bar.findAll('[role=tab]').find((one) => one.text() === name)!.trigger('click');
    return { bar, open, table, failed, asked, tab };
  }

  it('asks for the seats ticked while their tabs are open, and for none once the panel closes', async () => {
    const { bar, open, asked, tab } = opened();
    expect(asked).toEqual([]);
    await tab('Moves');
    expect(asked).toEqual([[1, 2]]);
    await bar.findAll('input[type=checkbox]')[2]!.setValue(true);
    expect(asked.at(-1)).toEqual([1, 2, 3]);
    open.value = false;
    await nextTick();
    expect(asked.at(-1)).toEqual([]);
    open.value = true;
    await nextTick();
    expect(asked.at(-1)).toEqual([1, 2, 3]);
    await tab('State');
    expect(asked.at(-1)).toEqual([]);
  });

  it('says a seat is on its way until the host has worked it out, or that it could not', async () => {
    const { bar, table, failed, tab } = opened();
    await tab('Views');
    const seat = () => bar.find('[aria-label="Seat 2"]').text();
    expect(seat()).toContain('Loading this seat.');
    failed.value = true;
    await nextTick();
    expect(seat()).toContain('This seat could not be shown. The bar says why.');
    failed.value = false;
    table.value = world.shown([1, 2]);
    await nextTick();
    expect(seat()).toContain('"data"');
  });
});
