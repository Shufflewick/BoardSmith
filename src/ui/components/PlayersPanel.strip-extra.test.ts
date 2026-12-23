// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { h } from 'vue';
import { mount } from '@vue/test-utils';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

const PLAYERS: Player[] = [
  { seat: 0, name: 'Alice' },
  { seat: 1, name: 'Bob' },
];

const hp = ({ player }: { player: Player }) => h('span', { class: 'hp' }, `HP ${player.seat}`);

function strip(slots: { 'player-strip-extra'?: typeof hp } = {}) {
  return mount(PlayersPanel, { props: { players: PLAYERS, playerSeat: 0, seatStrip: true }, slots });
}

describe('the seat strip #player-strip-extra slot (#1513)', () => {
  it('renders under each seat\'s token with that seat\'s player', () => {
    const seats = strip({ 'player-strip-extra': hp }).findAll('.strip-tokens .pt');

    expect(seats.map((seat) => seat.find('.hp').text())).toEqual(['HP 0', 'HP 1']);
    for (const seat of seats) expect(seat.element.lastElementChild!.classList.contains('hp')).toBe(true);
  });

  it('leaves the slot content reachable by assistive tech', () => {
    const content = strip({ 'player-strip-extra': hp }).findAll('.hp');

    expect(content).toHaveLength(PLAYERS.length);
    for (const el of content) {
      expect(el.element.closest('[aria-hidden="true"]')).toBeNull();
    }
  });

  it('keeps the content row at the token\'s height, so the strip keeps one height (#431)', () => {
    const wrapper = strip({ 'player-strip-extra': hp });
    for (const seat of wrapper.findAll('.strip-tokens .pt')) {
      expect((seat.element as HTMLElement).style.gridTemplateRows).toBe((seat.find('.tok').element as HTMLElement).style.height);
    }
  });

  it('adds nothing to a seat when the game gives no content', () => {
    for (const seat of strip().findAll('.strip-tokens .pt')) {
      expect(seat.findAll(':scope > :not(.bs-sr-only)')).toHaveLength(1);
      expect((seat.element as HTMLElement).style.gridTemplateRows).toBe('');
    }
  });
});
