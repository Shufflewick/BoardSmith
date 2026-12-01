// @vitest-environment jsdom
/**
 * A game's own board draws a seat's identity shape with the same component the
 * shell uses, so a seat is one shape everywhere in the game (#1864).
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { PlayerToken, PlayersPanel } from './index.js';

describe('PlayerToken from boardsmith/ui', () => {
  it("draws the shape the players panel draws for that seat, with the board's own glyph and size", () => {
    const panelShape = mount(PlayersPanel, {
      props: { players: [{ seat: 1, name: 'Alice' }, { seat: 2, name: 'Bob' }], playerSeat: 1, dueSeats: [] },
    }).findAll('.player-card')[1].find('.tok').classes().find(c => c.startsWith('sh-'));

    const tok = mount(PlayerToken, { props: { name: 'Bob', seat: 2, glyph: '2', size: 12 } }).find('.tok');

    expect(tok.classes()).toContain(panelShape);
    expect(tok.text()).toBe('2');
    expect(tok.attributes('style')).toContain('width: 12px');
  });
});
