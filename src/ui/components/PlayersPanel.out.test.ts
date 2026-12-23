// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

const PLAYERS: Player[] = [
  { seat: 1, name: 'Alice', color: '#d62828', out: 'Fell' },
  { seat: 2, name: 'Bob', color: '#1d4ed8' },
];

const panel = (seatStrip: boolean) => mount(PlayersPanel, { props: { players: PLAYERS, playerSeat: 2, seatStrip } });

describe('a seat the game marks as out (#1960)', () => {
  it('crosses the token, outlines the card and strikes the name on an open card, beside the out label', () => {
    const [out, standing] = panel(false).findAll('.player-card');

    expect(out!.classes()).toContain('is-out');
    expect(out!.find('.tok .out-cross').exists()).toBe(true);
    expect(out!.find('.player-name-row').text()).toMatch(/^Alice\s*Fell/);
    expect(standing!.classes()).not.toContain('is-out');
    expect(standing!.find('.out-cross').exists()).toBe(false);
    expect(standing!.find('.out-label').exists()).toBe(false);
  });

  it('crosses the token in the seat strip and names every seat for assistive tech, an out seat with its label', () => {
    const [out, standing] = panel(true).findAll('.strip-tokens .pt');

    expect(out!.find('.tok .out-cross').exists()).toBe(true);
    expect(out!.attributes('title')).toBe('Alice: Fell');
    expect(out!.find('.bs-sr-only').text()).toBe('Alice: Fell');
    expect(out!.find('.bs-sr-only').element.closest('[aria-hidden="true"]')).toBeNull();
    expect(standing!.find('.out-cross').exists()).toBe(false);
    expect(standing!.attributes('title')).toBe('Bob');
    expect(standing!.find('.bs-sr-only').text()).toBe('Bob');
  });
});
