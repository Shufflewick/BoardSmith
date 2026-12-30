// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineComponent, h, type PropType } from 'vue';
import { realtimePage, type RealtimeTestPage } from './testing.js';
import { defineUi } from '../define-ui.js';
import type { RealtimeBoardProps } from './controls.js';
import { playRealtime } from '../../realtime/index.js';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';

const Board = defineComponent({
  props: { view: { type: Object as PropType<RealtimeBoardProps<ShoveState>['view']>, required: true } },
  setup: (props) => () => h('p', { class: 'board' }, `${props.view.names.join(', ')}: ${props.view.alpha} ${JSON.stringify(props.view.outcome)}`),
});
const ui = defineUi<typeof shove>({
  board: Board,
  controls: [{ name: 'right', label: 'Right', keys: ['ArrowRight'] }],
  input: (active) => (active.includes('right') ? { move: 'right' } : null),
  stats: ({ seat, compact, current }: { seat: number; compact: boolean; current: ShoveState }) => h('span', { class: compact ? 'short' : 'long' }, `at ${current.pawns[seat - 1]!.x}`),
  touchControls: () => h('button', { class: 'touch' }),
});
const after = (...inputs: ShoveInput[]): ShoveState => playRealtime(shove, { seed: 's', seats: 2, steps: inputs.map((input) => ({ inputs: { 1: input }, reveal: 0 })) });

let page: RealtimeTestPage<ShoveState, ShoveInput>;
beforeEach(() => {
  localStorage.clear();
  page = realtimePage(shove, ui, { seats: 2 });
});
afterEach(() => page.close());

describe("a test of a real-time game's page (#2232)", () => {
  it("draws the game's own parts in BoardSmith's page, from the state alone", async () => {
    await page.show({ current: after() });
    expect(page.element.querySelector('.board')!.textContent).toBe('Seat 1, Seat 2: 1 null');
    expect(page.card(1).querySelector('.long')!.textContent).toBe('at 0');
    expect(page.token(1).querySelector('.short')!.textContent).toBe('at 0');
    await page.show({ current: after({ move: 'right' }), alpha: 0.5, names: ['Ada', 'Grace'] });
    expect(page.element.querySelector('.board')!.textContent).toBe('Ada, Grace: 0.5 null');
    expect(page.card(1).textContent).toContain('Ada');
    expect(page.card(1).querySelector('.long')!.textContent).toBe('at 1');
  });

  it('answers with the input the page would send for the keys held, and none for a watcher', async () => {
    await page.show({ current: after() });
    const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight' }));
    press();
    expect(page.input()).toEqual({ move: 'right' });
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight' }));
    expect(page.input()).toBeNull();
    await page.show({ current: after(), seat: null });
    press();
    expect(page.input()).toBeNull();
  });

  it('sends nothing for a watcher or a seat a bot plays, whatever the game makes of no controls', async () => {
    page.close();
    page = realtimePage(shove, { ...ui, input: () => ({ move: 'right' }) }, { seats: 2 });
    await page.show({ current: after() });
    expect(page.input()).toEqual({ move: 'right' });
    await page.show({ current: after(), seat: null });
    expect(page.input()).toBeNull();
    await page.show({ current: after(), bots: [1] });
    expect(page.input()).toBeNull();
  });

  it("puts the game's Action Panel controls behind Actions, as a player finds them", async () => {
    await page.show({ current: after() });
    expect(page.element.querySelector('[data-bs-control="right"]')).toBeNull();
    page.element.querySelector<HTMLElement>('button[aria-label^="Actions"]')!.click();
    await page.show({ current: after() });
    expect(page.element.querySelector('[data-bs-control="right"]')).not.toBeNull();
  });

  it('says how to reach a card while the sidebar is collapsed, and that a seat is not at the table', async () => {
    page.close();
    page = realtimePage(shove, { ...ui, sidebarStartsCollapsed: true }, { seats: 2 });
    await page.show({ current: after() });
    expect(() => page.card(2)).toThrow('Seat 2 has no open card: the sidebar is collapsed. Click its "Expand panel" button first.');
    page.element.querySelector<HTMLElement>('button[aria-label="Expand panel"]')!.click();
    await page.show({ current: after() });
    expect(page.card(2).textContent).toContain('Seat 2');
    expect(() => page.token(3)).toThrow('There is no seat 3 on the page, which has 2 seats.');
  });

  it('says why a seat has no card or token to give: nothing shown yet, or a seat past the rows the page draws', async () => {
    expect(() => page.token(1)).toThrow('The page shows nothing yet: call `show` first.');
    expect(() => page.card(1)).toThrow('The page shows nothing yet: call `show` first.');
    page.close();
    page = realtimePage({ ...shove, seats: { min: 1, max: 14 } }, { ...ui, stats: undefined }, { seats: 14 });
    await page.show({ current: after() });
    expect(page.card(12).textContent).toContain('Seat 12');
    expect(() => page.card(13)).toThrow('Seat 13 is not on the page, which draws only some of its 14 seats and counts the rest.');
    expect(() => page.token(13)).toThrow('Seat 13 is not on the page, which draws only some of its 14 seats and counts the rest.');
  });
});
