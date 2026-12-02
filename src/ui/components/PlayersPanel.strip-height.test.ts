// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

const PLAYERS: Player[] = [
  { seat: 0, name: 'Alice' },
  { seat: 1, name: 'Bob' },
];

function strip(dueSeats: number[]) {
  return mount(PlayersPanel, { props: { players: PLAYERS, playerSeat: 0, dueSeats, seatStrip: true } });
}

function actingTokenHeight(): string {
  const wrapper = strip([1]);
  const acting = wrapper.find('.strip-tokens .pt.strip-active .tok');
  expect(acting.exists(), 'the acting seat draws a token').toBe(true);
  return (acting.element as HTMLElement).style.height;
}

describe('the seat strip keeps one height across game states (#431)', () => {
  it.each([
    ['a seat is acting', [1]],
    ['every seat is acting', [0, 1]],
    ['no seat is acting (the game is over)', []],
  ])('reserves the acting token height when %s', (_state, dueSeats) => {
    const row = strip(dueSeats).find('.strip-tokens').element as HTMLElement;

    expect(row.style.minHeight).toBe(actingTokenHeight());
  });
});
