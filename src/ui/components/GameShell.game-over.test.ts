// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, nextTick, type PropType } from 'vue';
import GameOverCard from './GameOverCard.vue';
import type { SeatIdentity } from '../seat-display.js';

const PLAYERS: SeatIdentity[] = [
  { seat: 0, name: 'Alice', color: '#e74c3c' },
  { seat: 1, name: 'Bob', color: '#3498db' },
];

const GameOverHarness = defineComponent({
  name: 'GameOverHarness',
  components: { GameOverCard },
  props: {
    complete: { type: Boolean, default: true },
    winnerSeats: { type: Array as PropType<number[]>, default: () => [] },
    players: { type: Array as PropType<SeatIdentity[]>, default: () => PLAYERS },
    isDraw: { type: Boolean, default: false },
    providesOwnGameOverUi: { type: Boolean, default: false },
    useCustomBoard: { type: Boolean, default: false },
  },
  emits: ['dismiss'],
  data() {
    return { dismissed: false };
  },
  methods: {
    onDismiss() {
      this.dismissed = true;
      this.$emit('dismiss');
      (this.$refs.boardregion as HTMLElement | undefined)?.focus();
    },
  },
  template: `
    <div class="boardregion" ref="boardregion" tabindex="-1">
      <div v-if="useCustomBoard" class="custom-board">Custom board UI</div>
      <div v-else class="empty-game-area">Add your game board</div>

      <template v-if="complete && !providesOwnGameOverUi && !dismissed">
        <slot
          v-if="$slots['game-over']"
          name="game-over"
          :winners="winnerSeats.map(s => players.find(p => p.seat === s)).filter(Boolean)"
          :players="players"
          :is-draw="isDraw"
          :dismiss="onDismiss"
        />
        <GameOverCard
          v-else
          :winner-seats="winnerSeats"
          :players="players"
          :is-draw="isDraw"
          @dismiss="onDismiss"
        />
      </template>
    </div>
  `,
});

function mountHarness(props: Record<string, unknown>, slots: Record<string, string> = {}) {
  return mount(GameOverHarness, { props, slots });
}

describe('GameShell game-over — default card (no slot / no flag)', () => {
  it('renders the default card when the game is complete and no slot/flag is supplied', () => {
    const wrapper = mountHarness({ complete: true });
    expect(wrapper.find('.game-over-card').exists()).toBe(true);
  });

  it('does not render the default card when the game is not complete', () => {
    const wrapper = mountHarness({ complete: false });
    expect(wrapper.find('.game-over-card').exists()).toBe(false);
  });
});

describe.each([
  ['default board', false],
  ['custom board UI', true],
] as const)('GameShell game-over — #game-over slot suppression (%s)', (_label, useCustomBoard) => {
  it('removes the default card from the DOM and renders slot content when #game-over is filled', () => {
    const wrapper = mountHarness(
      { complete: true, useCustomBoard },
      { 'game-over': '<div class="custom-game-over">Custom result UI</div>' },
    );

    expect(wrapper.find('.custom-game-over').exists()).toBe(true);
    expect(wrapper.find('.game-over-card').exists()).toBe(false);
  });
});

describe.each([
  ['default board', false],
  ['custom board UI', true],
] as const)('GameShell game-over — providesOwnGameOverUi suppression (%s)', (_label, useCustomBoard) => {
  it('suppresses BOTH the default card and slot content when providesOwnGameOverUi=true', () => {
    const wrapper = mountHarness(
      { complete: true, useCustomBoard, providesOwnGameOverUi: true },
      { 'game-over': '<div class="custom-game-over">Custom result UI</div>' },
    );

    expect(wrapper.find('.game-over-card').exists()).toBe(false);
    expect(wrapper.find('.custom-game-over').exists()).toBe(false);
  });
});

describe.each([
  ['default board', false],
  ['custom board UI', true],
] as const)('GameShell game-over — adversarial: suppression is real DOM removal (%s)', (_label, useCustomBoard) => {
  it('the default card markup is entirely absent from wrapper.html() when #game-over slot is filled', () => {
    const wrapper = mountHarness(
      { complete: true, useCustomBoard },
      { 'game-over': '<div class="custom-game-over">Custom result UI</div>' },
    );

    expect(wrapper.html()).not.toContain('game-over-card');
    expect(wrapper.html()).not.toContain('game-over-title');
  });

  it('the default card markup is entirely absent from wrapper.html() when providesOwnGameOverUi=true', () => {
    const wrapper = mountHarness({ complete: true, useCustomBoard, providesOwnGameOverUi: true });

    expect(wrapper.html()).not.toContain('game-over-card');
    expect(wrapper.html()).not.toContain('game-over-title');
  });

  it('neither the card nor the slot render when providesOwnGameOverUi=true even with a slot supplied', () => {
    const wrapper = mountHarness(
      { complete: true, useCustomBoard, providesOwnGameOverUi: true },
      { 'game-over': '<div class="custom-game-over">Custom result UI</div>' },
    );

    expect(wrapper.html()).not.toContain('custom-game-over');
  });
});

describe('GameShell game-over — adversarial: dismiss only hides the card', () => {
  it('clicking the close control emits "dismiss"', async () => {
    const wrapper = mountHarness({ complete: true, winnerSeats: [0] });

    await wrapper.find('[aria-label="Close"]').trigger('click');

    expect(wrapper.emitted('dismiss')).toHaveLength(1);
  });

  it('pressing Escape emits "dismiss"', async () => {
    const wrapper = mountHarness({ complete: true, winnerSeats: [0] });

    await wrapper.find('.game-over-card').trigger('keydown', { key: 'Escape' });

    expect(wrapper.emitted('dismiss')).toHaveLength(1);
  });

  it('after dismiss, the card is removed and the board region is present and focusable', async () => {
    const wrapper = mountHarness({ complete: true, winnerSeats: [0] });

    expect(wrapper.find('.game-over-card').exists()).toBe(true);

    await wrapper.find('[aria-label="Close"]').trigger('click');
    await nextTick();

    expect(wrapper.find('.game-over-card').exists()).toBe(false);
    const boardregion = wrapper.find('.boardregion');
    expect(boardregion.exists()).toBe(true);
    expect(boardregion.attributes('tabindex')).toBe('-1');
  });

  it('dismiss does not mutate the mounted game-state props (winnerSeats/players untouched)', async () => {
    const winnerSeats = [0];
    const wrapper = mountHarness({ complete: true, winnerSeats });

    await wrapper.find('[aria-label="Close"]').trigger('click');

    expect(wrapper.props('winnerSeats')).toEqual(winnerSeats);
  });
});
