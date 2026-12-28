// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

const PLAYERS: Player[] = [
  { seat: 1, name: 'Alice', color: '#d62828' },
  { seat: 2, name: 'Bob', color: '#1d4ed8', waited: true },
];

afterEach(() => vi.restoreAllMocks());

describe('the players a game waits on, in the player cards (#2222)', () => {
  it('shows a waited seat among the twelve cards a crowded table shows, rather than dimming every card it shows (#2222 review F3)', () => {
    const players: Player[] = Array.from({ length: 14 }, (_, index) => ({ seat: index + 1, name: `Seat ${index + 1}`, waited: index === 13 }));
    const cards = mount(PlayersPanel, { props: { players, playerSeat: 1 } }).findAll('.player-card');

    expect(cards).toHaveLength(12);
    expect(cards.filter((card) => card.find('.tok .ring').exists()).map((card) => card.attributes('data-seat'))).toEqual(['14']);
    expect(cards[0]!.attributes('data-seat')).toBe('1');
  });

  it("enlarges or dims only the seat's own token, never one the game draws in its stats or details (#2222 review F4)", () => {
    const wrapper = mount(PlayersPanel, {
      props: { players: PLAYERS, playerSeat: 1 },
      slots: { 'player-details': '<span class="tok game-piece"></span>' },
    });
    const [idle, waited] = wrapper.findAll('.player-card');

    expect(idle!.find('.player-token-wrap .tok').classes()).toContain('seat-token');
    expect(idle!.find('.game-piece').classes()).not.toContain('seat-token');
    expect(waited!.find('.game-piece').classes()).not.toContain('seat-token');
  });
});

describe('the players a game waits on, in the seat strip (#2222)', () => {
  it('rings the waited seat, dims the other and tells a screen reader who is to move', () => {
    const [idle, waited] = mount(PlayersPanel, { props: { players: PLAYERS, playerSeat: 1, seatStrip: true } }).findAll('.strip-tokens .pt');

    expect(waited!.classes()).toContain('is-waited');
    expect(waited!.find('.tok .ring').exists()).toBe(true);
    expect(waited!.find('.bs-sr-only').text()).toBe('Bob, to move');
    expect(idle!.classes()).toContain('is-idle');
    expect(idle!.find('.tok .ring').exists()).toBe(false);
    expect(idle!.find('.bs-sr-only').text()).toBe('Alice');
  });

  it('pulses tokens that start waiting at different times in step, so several seats waited on at once throb together, and keeps them in step when a hidden list shows again (#2222 review F5)', async () => {
    const clock = vi.spyOn(performance, 'now');
    const ring = () => mount(PlayersPanel, { props: { players: PLAYERS, playerSeat: 1, seatStrip: true } }).get('.is-waited .tok .ring');
    const phaseAt = async (now: number, started: ReturnType<typeof ring>) => {
      clock.mockReturnValue(now);
      await started.trigger('animationstart');
      const { animationDelay, animationDuration } = (started.element as SVGElement).style;
      return (now + parseFloat(animationDelay)) % parseFloat(animationDuration);
    };
    const early = ring();
    const late = ring();

    expect(await phaseAt(250, early)).toBeCloseTo(0);
    expect(await phaseAt(5_650, late)).toBeCloseTo(0);
    expect(await phaseAt(9_123, early)).toBeCloseTo(0);
  });
});
