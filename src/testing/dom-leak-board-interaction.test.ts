// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { defineComponent, h, nextTick, type PropType } from 'vue';
import {
  useBoardInteraction,
  createBoardInteraction,
  BOARD_INTERACTION_KEY,
  anchorAttrs,
} from '../ui/composables/useBoardInteraction.js';
import { collectCards, makeSecretHandGame, type ViewNode } from './dom-leak.test-helper.js';
import { renderAsSeat, assertNoHiddenInfoLeak } from './dom-leak.js';

const makeGame = () => makeSecretHandGame('interaction-leak');

const InteractiveBoard = defineComponent({
  name: 'InteractiveBoard',
  props: {
    gameView: { type: Object as PropType<ViewNode | null>, default: null },
    playerSeat: { type: Number, default: 0 },
    fullTree: { type: Object as PropType<ViewNode | null>, default: null },
  },
  setup(props) {
    const interaction = useBoardInteraction();
    return () =>
      h(
        'div',
        { class: 'board' },
        collectCards(props.fullTree ?? props.gameView ?? {}).map((card) =>
          h('div', {
            ...anchorAttrs({ id: card.id, name: card.name }, 'card'),
            'aria-label': card.name ?? 'a face-down card',
            'data-selectable': String(interaction.isSelectableElement({ id: card.id })),
          }),
        ),
      );
  },
});

describe('renderAsSeat — board interaction provider', () => {
  it('mounts a board that calls useBoardInteraction() with no wiring from the caller', async () => {
    const tg = makeGame();

    const wrapper = await renderAsSeat(tg, 1, { component: InteractiveBoard });

    expect(wrapper.find('.board').exists()).toBe(true);
    expect(wrapper.html()).toContain('1-secret-card');
    wrapper.unmount();
  });

  it('lets a caller hand the board its own interaction under the exported key', async () => {
    const tg = makeGame();

    const ownCard = collectCards(tg.getPlayerView(1).state as ViewNode).find(
      (card) => card.name === '1-secret-card',
    );
    expect(ownCard?.id).toBeDefined();
    const cardId = ownCard!.id as number;

    const interaction = createBoardInteraction();
    const wrapper = await renderAsSeat(tg, 1, {
      component: InteractiveBoard,
      provide: { [BOARD_INTERACTION_KEY]: interaction },
    });
    // A table seat's controller owns the interaction's targets, so they are set after the mount, not pre-loaded.
    interaction.setValidElements([{ id: cardId, ref: { id: cardId } }], () => {});
    await nextTick();

    expect(wrapper.find(`[data-bs-el-id="${cardId}"]`).attributes('data-selectable')).toBe('true');
    wrapper.unmount();
  });
});

describe('assertNoHiddenInfoLeak — board that calls useBoardInteraction()', () => {
  it('reaches a leak verdict instead of an injection error', async () => {
    const tg = makeGame();

    await expect(
      assertNoHiddenInfoLeak(tg, 1, { component: InteractiveBoard }),
    ).resolves.not.toThrow();
  });

  it('still catches a deliberately leaky interaction-driven board by name', async () => {
    const tg = makeGame();

    await expect(
      assertNoHiddenInfoLeak(tg, 1, {
        component: InteractiveBoard,
        componentProps: { fullTree: tg.game.toJSON() },
      }),
    ).rejects.toThrow(/2-secret-card/);
  });
});
