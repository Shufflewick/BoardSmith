// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import CheckersBoard from './CheckersBoard.vue';
import { checkers } from './checkers.js';
import ActionPanel from '../ui/ActionPanel.vue';
import { provideSeat } from '../ui/seat.js';
import { jumpPosition, opening, pieceOn, table } from '../ui/table.test-helper.js';

// A page for seat 1: the board and the action panel, sharing one seat and wired to nothing else.
async function page(first: ReturnType<typeof opening>) {
  const game = table(checkers, first);
  await game.open();
  const wrapper = mount(
    defineComponent({
      setup() {
        provideSeat(game.seat(1));
        return () => h('div', [h(CheckersBoard), h(ActionPanel)]);
      },
    }),
  );
  const square = (name: string) => wrapper.get(`[data-square="${name}"]`);
  const marked = (mark: 'target' | 'picked') => wrapper.findAll(`[data-${mark}]`).map((found) => found.attributes('data-square'));
  const button = (text: string) => wrapper.findAll('.bs-stepped-panel button').find((found) => found.text() === text)!;
  const settle = async () => {
    await game.settled();
    await flushPromises();
  };
  return { game, wrapper, square, marked, button, settle };
}

describe('the checkers board and the action panel', () => {
  it('highlights on the board the pieces a move started in the panel can pick', async () => {
    const { marked, button, wrapper } = await page(opening());
    expect(marked('target')).toEqual(['b6', 'd6', 'f6', 'h6']);
    await button('Move').trigger('click');
    await flushPromises();
    expect(wrapper.get('.bs-stepped-panel__prompt').text()).toContain('Move: Select a piece to move');
    expect(marked('target')).toEqual(['b6', 'd6', 'f6', 'h6']);
  });

  it('starts the move in the panel when a piece is picked on the board, and plays it from either', async () => {
    const { game, square, marked, button, wrapper, settle } = await page(opening());
    const piece = pieceOn(game.state, 'b6');
    await square('b6').trigger('click');
    await flushPromises();
    expect(wrapper.get('.bs-stepped-panel__prompt').text()).toContain('Move: Select where it moves');
    expect(marked('picked')).toEqual(['b6']);
    expect(marked('target')).toEqual(['a5', 'c5']);
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((found) => found.text())).toEqual(['a5', 'c5']);
    await button('c5').trigger('click');
    await settle();
    expect(game.state.data.pieces[piece]!.square).toBe('c5');
    expect(marked('target')).toEqual([]);
  });

  it('shows a multi-jump hop by hop on the board and in the panel before it is played', async () => {
    const { game, square, marked, wrapper, settle } = await page(jumpPosition());
    await square('c7').trigger('click');
    await flushPromises();
    expect(marked('target')).toEqual(['e5']);
    expect(wrapper.findAll('.bs-stepped-panel__options button').map((found) => found.text())).toEqual(['e5 → c3', 'e5 → g3']);
    await square('e5').trigger('click');
    await flushPromises();
    expect(marked('picked')).toEqual(['c7', 'e5']);
    expect(marked('target')).toEqual(['c3', 'g3']);
    expect(wrapper.get('.bs-stepped-panel__path').text()).toBe('So far: e5');
    expect(game.state.data.pieces['a']!.square).toBe('c7');
    await square('g3').trigger('click');
    await settle();
    expect(game.state.data.pieces).toEqual({ a: { seat: 1, king: false, square: 'g3' }, c: { seat: 2, king: false, square: 'd4' } });
  });

  it('says in the panel why a move cannot be made yet', async () => {
    const { button, wrapper } = await page(opening());
    expect(wrapper.get('.bs-stepped-panel__reason').text()).toBe('Move a piece first');
    await button('End Turn').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('Move a piece first');
  });
});
