// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, provide, ref, type Ref } from 'vue';
import ActionPanel from '../ActionPanel.vue';
import AutoUI from '../AutoUI.vue';
import { useActionController } from '../../../composables/useActionController.js';
import { useBoardActionBridge } from '../../../composables/useBoardActionBridge.js';
import {
  createBoardInteraction,
  provideBoardInteraction,
  type BoardInteraction,
} from '../../../composables/useBoardInteraction.js';
import { GAME_CONTEXT_KEYS } from '../../../composables/useGameContext.js';
import type { EnrichedActionMetadata } from '../../../composables/useActionControllerTypes.js';

async function flush(n = 10): Promise<void> {
  for (let i = 0; i < n; i++) {
    await nextTick();
    await Promise.resolve();
  }
}

const GAME_VIEW = {
  id: 1,
  className: 'World',
  name: 'world',
  children: [
    { id: 11, className: 'Holding', name: 'holding-1', attributes: {}, children: [] },
    {
      id: 12,
      className: 'Holding',
      name: 'holding-2',
      attributes: {},
      children: [{ id: 121, className: 'Log', name: 'log', attributes: {}, children: [] }],
    },
  ],
};

const HOLDINGS = [
  { id: 11, display: 'Holding 1' },
  { id: 12, display: 'Holding 2' },
];
const tendAction: EnrichedActionMetadata = {
  name: 'tend',
  prompt: 'Tend',
  selections: [{ name: 'neighbour', type: 'element', prompt: 'Choose a holding', validElements: HOLDINGS }],
};

const waitAction: EnrichedActionMetadata = { name: 'wait', prompt: 'Wait', selections: [] };

const AVAILABLE = ['tend', 'wait'];
const METADATA = { tend: tendAction, wait: waitAction };

interface Harness {
  board: BoardInteraction;
  wrapper: ReturnType<typeof mount>;
  sendAction: ReturnType<typeof vi.fn>;
  isMyTurn: Ref<boolean>;
}

function mountHarness(): Harness {
  const sendAction = vi.fn().mockResolvedValue({ success: true });
  const fetchPickChoices = vi.fn(() => Promise.resolve({ success: true, validElements: HOLDINGS }));

  let board!: BoardInteraction;
  const isMyTurn = ref(true);

  const Host = defineComponent({
    name: 'CandidateHookHost',
    setup() {
      board = createBoardInteraction();
      provideBoardInteraction(board);
      const controller = useActionController({
        sendAction,
        availableActions: ref(AVAILABLE),
        actionMetadata: ref(METADATA),
        isMyTurn,
        autoFill: false,
        autoExecute: true,
        fetchPickChoices,
      });
      provide(GAME_CONTEXT_KEYS.actionController, controller);
      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn,
        autoEndTurn: ref(false),
        actionMetadata: ref(METADATA),
        availableActions: ref(AVAILABLE),
        disabledActions: ref({}),
        isViewingHistory: ref(false),
        runnerIdentity: ref(undefined),
      });
      return () =>
        h('div', [
          h(ActionPanel, {
            availableActions: AVAILABLE,
            actionMetadata: METADATA,
            isMyTurn: true,
          }),
          h(AutoUI, { gameView: GAME_VIEW, playerSeat: 0 }),
        ]);
    },
  });

  const wrapper = mount(Host, { attachTo: document.body });
  return { board, wrapper, sendAction, isMyTurn };
}

describe('an anchored candidate carries a stable hook (#189)', () => {
  it('is findable by the display text the panel would have shown', async () => {
    const { wrapper } = mountHarness();
    await flush();

    await wrapper.find('[data-bs-action="tend"]').trigger('click');
    await flush();

    const hits = wrapper.findAll('[data-bs-candidate="Holding 1"]');
    expect(hits).toHaveLength(1);
    expect(hits[0].attributes('data-bs-el-id')).toBe('11');

    wrapper.unmount();
  });

  it('answers the selection when that candidate is pressed', async () => {
    const { wrapper, sendAction } = mountHarness();
    await flush();

    await wrapper.find('[data-bs-action="tend"]').trigger('click');
    await flush();

    await wrapper.find('[data-bs-candidate="Holding 2"]').trigger('click');
    await flush();

    expect(sendAction).toHaveBeenCalledWith('tend', { neighbour: 12 });
    wrapper.unmount();
  });

  it('marks every candidate and nothing else', async () => {
    const { wrapper } = mountHarness();
    await flush();

    await wrapper.find('[data-bs-action="tend"]').trigger('click');
    await flush();

    const labels = wrapper
      .findAll('[data-bs-candidate]')
      .map(w => w.attributes('data-bs-candidate'))
      .sort();
    expect(labels).toEqual(['Holding 1', 'Holding 2']);

    wrapper.unmount();
  });

  it('leaves only the hooks that start the action when the pick is over, and none off turn', async () => {
    const { board, wrapper, isMyTurn } = mountHarness();
    await flush();

    await wrapper.find('[data-bs-action="tend"]').trigger('click');
    await flush();
    expect(wrapper.findAll('[data-bs-candidate]').length).toBe(2);

    board.clear();
    await flush();
    expect(board.currentAction).toBeNull();
    expect(wrapper.findAll('[data-bs-candidate]')).toHaveLength(2);

    isMyTurn.value = false;
    await flush();
    expect(wrapper.findAll('[data-bs-candidate]')).toHaveLength(0);
    wrapper.unmount();
  });
});
