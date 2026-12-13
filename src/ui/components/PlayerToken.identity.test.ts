// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayerToken from './PlayerToken.vue';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

const SEAT_ORDER: Player[] = [
  { seat: 1, name: 'Alice' },
  { seat: 2, name: 'Bob' },
  { seat: 3, name: 'Carol' },
];

function shapesBySeat(players: Player[], props: Record<string, unknown> = {}): Record<number, string> {
  const wrapper = mount(PlayersPanel, {
    props: { players, playerSeat: 1, dueSeats: [2], ...props },
  });
  const cards = wrapper.findAll('.player-card');
  expect(cards).toHaveLength(players.length);
  const out: Record<number, string> = {};
  cards.forEach((card, i) => {
    const cls = card.find('.tok').classes().find(c => c.startsWith('sh-'));
    expect(cls, `seat ${players[i].seat} rendered no shape class`).toBeTruthy();
    out[players[i].seat] = cls!;
  });
  return out;
}

describe('PlayerToken shape is derived from seat, not render position', () => {
  it('gives a seat the same shape no matter where it sits in the rendered list', () => {
    const seatOrdered = shapesBySeat(SEAT_ORDER);
    const turnOrdered = shapesBySeat([...SEAT_ORDER].reverse());

    expect(turnOrdered).toEqual(seatOrdered);
    expect(new Set(Object.values(seatOrdered)).size).toBe(SEAT_ORDER.length);
  });

  it('agrees with a token mounted standalone for the same seat (panel vs turn indicator)', () => {
    const panelShapes = shapesBySeat([...SEAT_ORDER].reverse());
    for (const player of SEAT_ORDER) {
      const standalone = mount(PlayerToken, { props: { name: player.name, seat: player.seat } });
      const cls = standalone.find('.tok').classes().find(c => c.startsWith('sh-'));
      expect(cls).toBe(panelShapes[player.seat]);
    }
  });

  it('keeps the seat strip in step with the full cards for the same seat', () => {
    const cardShapes = shapesBySeat(SEAT_ORDER);
    const strip = mount(PlayersPanel, {
      props: { players: [...SEAT_ORDER].reverse(), playerSeat: 1, dueSeats: [2], seatStrip: true },
    });
    const toks = strip.findAll('.strip-tokens .tok');
    expect(toks).toHaveLength(SEAT_ORDER.length);
    const reversed = [...SEAT_ORDER].reverse();
    toks.forEach((tok, i) => {
      const cls = tok.classes().find(c => c.startsWith('sh-'));
      expect(cls).toBe(cardShapes[reversed[i].seat]);
    });
  });

  it.each([
    ['Player 2', '2'],
    ['Seat 12', '12'],
    ['Seat 2 (bot)', '2'],
    ['Alice', 'A'],
    ['seat', 'S'],
  ])('draws %j as the glyph %j: default seat names show their number, a note in brackets after it too (#1044, #1140, #1995)', (name, glyph) => {
    expect(mount(PlayerToken, { props: { name, seat: 2 } }).find('.tok').text()).toBe(glyph);
  });

  it.each([
    [1, 'sh-circle'],
    [2, 'sh-heart'],
    [3, 'sh-triangle'],
    [4, 'sh-diamond'],
    [5, 'sh-pentagon'],
    [6, 'sh-hexagon'],
    [7, 'sh-shield'],
    [8, 'sh-octagon'],
    [9, 'sh-triarm'],
    [10, 'sh-star'],
    [11, 'sh-hendecagon'],
    [12, 'sh-plus'],
    [13, 'sh-square'],
    [40, 'sh-square'],
  ])('draws seat %i as %s, a shape whose side count is the seat number up to 12 (#1828)', (seat, shape) => {
    const cls = mount(PlayerToken, { props: { name: 'A', seat } }).find('.tok').classes().find(c => c.startsWith('sh-'));
    expect(cls).toBe(shape);
  });

  it('outlines only the acting seat in the strip, in that token\'s own shape (#1828)', () => {
    const strip = mount(PlayersPanel, {
      props: { players: SEAT_ORDER, playerSeat: 1, dueSeats: [2], seatStrip: true },
    });
    const toks = strip.findAll('.strip-tokens .tok');
    expect(toks.map(tok => tok.find('.ring').exists())).toEqual([false, true, false]);
    expect(toks[1].find('.ring path').attributes('d')).toBe(toks[1].find('.shape path').attributes('d'));
  });

  it('sizes the glyph from --tok-glyph-size, defaulting to its share of the token, so a small piece can keep a readable number (#1952)', () => {
    const tok = mount(PlayerToken, { props: { name: 'Seat 2', seat: 2, glyph: '2', size: 14 } }).find('.tok');
    expect((tok.element as HTMLElement).style.fontSize).toBe('var(--tok-glyph-size, 6px)');
  });
});
