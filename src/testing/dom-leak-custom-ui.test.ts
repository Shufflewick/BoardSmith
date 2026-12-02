// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { defineComponent, h, onMounted, ref, type PropType } from 'vue';
import {
  collectCards,
  makeSecretHandGame,
  type SecretHandGame,
  type ViewNode,
} from './dom-leak.test-helper.js';
import type { TestGame } from './test-game.js';
import { assertNoHiddenInfoLeak, preloadSeatRenderer, renderAsSeat } from './dom-leak.js';

// Loads the renderer's module graph at collection, outside the first test's timeout (#354).
await preloadSeatRenderer();

const makeGame = () => makeSecretHandGame('custom-ui-leak');

function authoritativeView(tg: TestGame<SecretHandGame>): unknown {
  return tg.game.toJSON();
}

const CardBoard = defineComponent({
  name: 'CardBoard',
  props: {
    gameView: { type: Object as PropType<ViewNode | null>, default: null },
    playerSeat: { type: Number, default: 0 },
    fullTree: { type: Object as PropType<ViewNode | null>, default: null },
  },
  setup(props) {
    return () =>
      h(
        'div',
        { class: 'board' },
        collectCards(props.fullTree ?? props.gameView ?? {}).map((card) =>
          h('div', {
            'data-element-id': String(card.id ?? ''),
            'aria-label': card.name ?? 'a face-down card',
          }),
        ),
      );
  },
});

const ContractBoard = defineComponent({
  name: 'ContractBoard',
  props: {
    gameView: { type: Object as PropType<ViewNode | null>, default: null },
    playerSeat: { type: Number, required: true },
    isMyTurn: { type: Boolean, required: true },
    availableActions: { type: Array as PropType<string[]>, required: true },
    actionController: { type: Object as PropType<Record<string, unknown>>, required: true },
  },
  setup(props) {
    return () =>
      h('div', {
        class: 'board',
        'data-seat': String(props.playerSeat),
        'data-my-turn': String(props.isMyTurn),
        'data-actions': props.availableActions.join(','),
        'data-current-action': String((props.actionController.currentAction as { value: string | null }).value),
      });
  },
});

describe('assertNoHiddenInfoLeak — custom UI component', () => {
  it('catches a leak in a game\'s OWN board that AutoUI would never surface', async () => {
    const tg = makeGame();

    // Seat 2 is off turn, so its AutoUI offers no `peek` targets (the fixture's own leak); only the board can leak.
    await expect(assertNoHiddenInfoLeak(tg, 2)).resolves.not.toThrow();

    await expect(
      assertNoHiddenInfoLeak(tg, 2, {
        component: CardBoard,
        componentProps: { fullTree: authoritativeView(tg) },
      }),
    ).rejects.toThrow(/1-secret-card/);
  });

  it('passes for a custom board that renders only the redacted per-seat view', async () => {
    const tg = makeGame();

    await expect(
      assertNoHiddenInfoLeak(tg, 1, { component: CardBoard }),
    ).resolves.not.toThrow();
    await expect(
      assertNoHiddenInfoLeak(tg, 2, { component: CardBoard }),
    ).resolves.not.toThrow();
  });

  it('supplies the standard scaffold contract props, so a real board needs no componentProps', async () => {
    const tg = makeGame();

    await expect(
      assertNoHiddenInfoLeak(tg, 1, { component: ContractBoard }),
    ).resolves.not.toThrow();
  });

  it('ignores a componentProps-supplied gameView — the scan always renders the real per-seat view', async () => {
    const tg = makeGame();

    await expect(
      assertNoHiddenInfoLeak(tg, 1, {
        component: CardBoard,
        componentProps: { gameView: authoritativeView(tg) },
      }),
    ).resolves.not.toThrow();
  });
});

const SelfSizingBoard = defineComponent({
  name: 'SelfSizingBoard',
  props: { gameView: { type: Object as PropType<ViewNode | null>, default: null } },
  setup() {
    const root = ref<HTMLElement | null>(null);
    onMounted(() => new ResizeObserver(() => {}).observe(root.value as HTMLElement));
    return () => h('div', { class: 'board', ref: root });
  },
});

describe('renderAsSeat — the browser APIs a board may rely on (#404)', () => {
  it('mounts a board that observes its own size, which jsdom alone cannot', async () => {
    const wrapper = await renderAsSeat(makeGame(), 1, { component: SelfSizingBoard });

    expect(wrapper.find('.board').exists()).toBe(true);
    wrapper.unmount();
  });
});
