// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

const PLAYERS: Player[] = [
  { seat: 0, name: 'Alice' },
  { seat: 1, name: 'Bob' },
  { seat: 2, name: 'Carol' },
];

function mountPanel(slots: Record<string, string> = {}) {
  return mount(PlayersPanel, { props: { players: PLAYERS, playerSeat: 0 }, slots });
}

describe('B13: per-seat vertical cost', () => {
  it('renders #player-token-extra inside the token column, not the info column', () => {
    const wrapper = mountPanel({ 'player-token-extra': '<img class="portrait" src="p.png" alt="" />' });
    const card = wrapper.findAll('.player-card')[1];
    expect(card.find('.player-token-wrap .portrait').exists()).toBe(true);
    expect(card.find('.player-info .portrait').exists()).toBe(false);
  });

  it('gives the slot its player, so per-seat content can differ per seat', () => {
    const wrapper = mountPanel({ 'player-token-extra': '<template #default="{ player }"><i class="n">{{ player.name }}</i></template>' });
    expect(wrapper.findAll('.player-token-wrap .n').map(n => n.text())).toEqual(['Alice', 'Bob', 'Carol']);
  });
});
