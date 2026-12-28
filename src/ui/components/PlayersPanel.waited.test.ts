// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

const PLAYERS: Player[] = [
  { seat: 1, name: 'Alice', color: '#d62828' },
  { seat: 2, name: 'Bob', color: '#1d4ed8', waited: true },
];

afterEach(() => vi.restoreAllMocks());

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

  it('pulses tokens that start waiting at different times in step, so several seats waited on at once throb together', () => {
    const clock = vi.spyOn(performance, 'now');
    const ringAt = (now: number) => {
      clock.mockReturnValue(now);
      const ring = mount(PlayersPanel, { props: { players: PLAYERS, playerSeat: 1, seatStrip: true } }).get('.is-waited .tok .ring').element as SVGElement;
      return { delay: parseFloat(ring.style.animationDelay), period: parseFloat(ring.style.animationDuration) };
    };
    const early = ringAt(250);
    const late = ringAt(250 + 3 * early.period + 400);

    expect((250 + early.delay) % early.period).toBeCloseTo(0);
    expect((250 + 3 * early.period + 400 + late.delay) % late.period).toBeCloseTo(0);
    expect(late.delay).not.toBe(early.delay);
  });
});
