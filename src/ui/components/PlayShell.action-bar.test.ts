// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, inject, nextTick, ref, type Ref } from 'vue';
import PlayShell from './PlayShell.vue';
import { GAME_CONTEXT_KEYS } from '../composables/useGameContext.js';
import { useActionController } from '../composables/useActionController.js';
import type { EnrichedActionMetadata } from '../composables/useActionControllerTypes.js';
import type { UseActionControllerReturn } from '../composables/useActionControllerTypes.js';
import { BOARD_INTERACTION_KEY, anchorAttrs, candidateAttrs, createBoardInteraction, pickSurfaceAttrs, type BoardInteraction } from '../composables/useBoardInteraction.js';
import { AUTO_UI_ON_SCREEN } from '../composables/actionPanel.js';

class PanelResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', PanelResizeObserver);
  localStorage.clear();
});

// Torn down between tests: focus tests live in the real document, where a leftover shell answers activeElement.
const mounted: VueWrapper[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  vi.unstubAllGlobals();
});

const MOVE: EnrichedActionMetadata = {
  name: 'move',
  prompt: 'Walk one sector',
  selections: [
    {
      name: 'direction',
      type: 'choice',
      prompt: 'Which way?',
      choices: [
        { value: 'north', display: 'North' },
        { value: 'south', display: 'South' },
      ],
    },
  ],
};

const REST: EnrichedActionMetadata = {
  name: 'rest',
  prompt: 'Rest here',
  selections: [
    {
      name: 'hours',
      type: 'choice',
      prompt: 'How long?',
      choices: [
        { value: '1', display: 'An hour' },
        { value: '2', display: 'Two hours' },
      ],
    },
  ],
};

const ACTIONS = ['move', 'rest'];
const METADATA: Record<string, EnrichedActionMetadata> = { move: MOVE, rest: REST };

async function flush(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) {
    await nextTick();
    await Promise.resolve();
  }
}

interface Mounted {
  wrapper: VueWrapper;
  controller: UseActionControllerReturn;
  enumerated: Ref<string[]>;
}

function mountDock(
  options: {
    props?: Record<string, unknown>;
    attach?: boolean;
    board?: BoardInteraction;
    boardSlot?: () => unknown;
    metadata?: Record<string, EnrichedActionMetadata>;
  } = {},
): Mounted {
  const metadata = options.metadata ?? METADATA;
  const enumerated = ref(Object.keys(metadata));
  const controller = useActionController({
    sendAction: async () => ({ success: true }),
    availableActions: enumerated,
    actionMetadata: ref(metadata),
    isMyTurn: ref(true),
    fetchActionQuote: async () => ({ success: true, lines: ['3 gold'] }),
    fetchPickChoices: async (action, pick) => {
      const asked = metadata[action]?.selections.find((selection) => selection.name === pick);
      return { success: true, choices: asked?.choices, validElements: asked?.validElements, multiSelect: asked?.multiSelect };
    },
  });
  const wrapper = mount(PlayShell, {
    props: {
      boardFailed: false,
      players: [{ seat: 0, name: 'Ivy' }, { seat: 1, name: 'Rook' }],
      playerSeat: 0,
      messages: [],
      mayAct: true,
      availableActions: Object.keys(metadata),
      actionMetadata: metadata,
      panelToken: { name: 'Ivy', seat: 0 },
      ...options.props,
    },
    slots: {
      board: options.boardSlot ?? (() => h('div', { class: 'my-board' }, 'board')),
      controls: () => h('button', { class: 'my-controls' }, 'More'),
    },
    ...(options.attach ? { attachTo: document.body } : {}),
    global: {
      provide: {
        [GAME_CONTEXT_KEYS.actionController as symbol]: controller,
        ...(options.board ? { [BOARD_INTERACTION_KEY as symbol]: options.board } : {}),
      },
    },
  });
  mounted.push(wrapper);
  return { wrapper, controller, enumerated };
}

const actionsControl = (wrapper: VueWrapper) => wrapper.get('.sidebar [aria-controls="bs-actionbar"]');
const closeButton = (wrapper: VueWrapper) => wrapper.find('[data-testid="bs-actionbar-close"]');
const shown = (wrapper: VueWrapper) => wrapper.find('#bs-actionbar').exists();
const offered = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-bs-action]').map((button) => button.attributes('data-bs-action'));
const saved = () => localStorage.getItem('boardsmith-preference:boardsmith:actionPanel');

describe('the Action Panel is ON or OFF, and OFF to start on a custom board', () => {
  it('starts OFF: the bar is not in the page and the board takes no bottom chrome', async () => {
    const { wrapper } = mountDock();
    await flush();
    expect(shown(wrapper)).toBe(false);
    expect(wrapper.classes()).toContain('action-panel-off');
    expect(actionsControl(wrapper).attributes('aria-expanded')).toBe('false');
  });

  it('opens from Actions and stays ON across turns until closed with X', async () => {
    const { wrapper } = mountDock();
    await flush();
    await actionsControl(wrapper).trigger('click');
    await flush();
    expect(shown(wrapper)).toBe(true);
    expect(wrapper.classes()).not.toContain('action-panel-off');
    expect(actionsControl(wrapper).attributes('aria-expanded')).toBe('true');
    expect(offered(wrapper)).toEqual(ACTIONS);

    await wrapper.setProps({ mayAct: false });
    await wrapper.setProps({ mayAct: true });
    await flush();
    expect(shown(wrapper), 'a new turn put the panel away').toBe(true);

    await closeButton(wrapper).trigger('click');
    await flush();
    expect(shown(wrapper)).toBe(false);
  });

  it('turns OFF from Actions as well', async () => {
    const { wrapper } = mountDock();
    await actionsControl(wrapper).trigger('click');
    await flush();
    await actionsControl(wrapper).trigger('click');
    await flush();
    expect(shown(wrapper)).toBe(false);
  });

  it('saves the choice for every game, so the next shell starts as the player left it', async () => {
    const first = mountDock();
    await actionsControl(first.wrapper).trigger('click');
    await flush();
    expect(saved()).toBe('"open"');
    first.wrapper.unmount();
    mounted.length = 0;

    const next = mountDock();
    await flush();
    expect(shown(next.wrapper)).toBe(true);
  });

  it('starts as the host seeds it while the player has never chosen, and as the player chose after that', async () => {
    const seeded = mountDock({ props: { actionPanelSeed: 'open' } });
    await flush();
    expect(shown(seeded.wrapper)).toBe(true);
    await closeButton(seeded.wrapper).trigger('click');
    await flush();
    seeded.wrapper.unmount();
    mounted.length = 0;

    const chosen = mountDock({ props: { actionPanelSeed: 'open' } });
    await flush();
    expect(shown(chosen.wrapper), 'the host seed overrode the player\'s own OFF').toBe(false);
  });

  it('marks Actions when the game waits on this seat while the panel is OFF, and not once it is ON', async () => {
    const { wrapper } = mountDock();
    await flush();
    expect(actionsControl(wrapper).attributes('aria-label')).toBe('Actions, your move');
    await wrapper.setProps({ mayAct: false });
    expect(actionsControl(wrapper).attributes('aria-label')).toBe('Actions');
    await wrapper.setProps({ mayAct: true });
    await actionsControl(wrapper).trigger('click');
    await flush();
    expect(actionsControl(wrapper).attributes('aria-label')).toBe('Actions');
  });
});

describe('the shell shows the panel by itself when only the panel can answer, without changing the saved OFF', () => {
  it('while the board shows its error message', async () => {
    const { wrapper } = mountDock({ props: { boardFailed: true } });
    await flush();
    expect(shown(wrapper)).toBe(true);
    expect(closeButton(wrapper).exists(), 'X offered on a panel it cannot close').toBe(false);
    await wrapper.setProps({ boardFailed: false });
    await flush();
    expect(shown(wrapper)).toBe(false);
    expect(saved()).toBeNull();
  });

  it('while the automatic UI is on screen', async () => {
    const AutoBoard = defineComponent({
      setup() {
        const onScreen = inject(AUTO_UI_ON_SCREEN)!;
        onScreen.value++;
        return () => h('div', 'auto');
      },
    });
    const { wrapper } = mountDock({ boardSlot: () => h(AutoBoard) });
    await flush();
    expect(shown(wrapper)).toBe(true);
    expect(wrapper.attributes('data-bs-custom-board')).toBeUndefined();
    expect(closeButton(wrapper).exists()).toBe(false);
  });

  it('while a pick is open that the board does not take, and closes again when it resolves', async () => {
    const { wrapper, controller } = mountDock();
    await flush();
    expect(wrapper.attributes('data-bs-custom-board')).toBe('true');
    await controller.start('move');
    await flush();
    expect(shown(wrapper)).toBe(true);
    expect(closeButton(wrapper).exists()).toBe(false);

    controller.cancel();
    await flush();
    expect(shown(wrapper)).toBe(false);
    expect(saved()).toBeNull();
  });

  it('not while the board takes the open pick itself', async () => {
    const { wrapper, controller } = mountDock({
      board: createBoardInteraction(),
      boardSlot: () => h('div', { class: 'my-board', ...pickSurfaceAttrs('direction') }),
    });
    await flush();
    await controller.start('move');
    await flush();
    expect(shown(wrapper)).toBe(false);
  });

  it('while a finished action waits for its Confirm, which only the panel offers', async () => {
    const buy: EnrichedActionMetadata = { ...MOVE, name: 'buy', quote: true };
    const { wrapper, controller } = mountDock({
      metadata: { buy },
      board: createBoardInteraction(),
      boardSlot: () => h('div', { class: 'my-board', ...pickSurfaceAttrs('direction') }),
    });
    await controller.start('buy');
    await flush();
    expect(shown(wrapper), 'the board takes the pick, so the panel stays OFF').toBe(false);
    await controller.fill('direction', 'north');
    await flush();
    expect(controller.awaitingConfirmation.value).toBe(true);
    expect(shown(wrapper)).toBe(true);
    expect(saved()).toBeNull();
  });

  it.each([
    { kind: 'may be skipped', extra: { optional: true } },
    { kind: 'takes several and needs Done', extra: { type: 'elements' as const, multiSelect: { min: 1, max: 2 } } },
  ])('while a pick the board offers every candidate of $kind, which only the panel finishes', async ({ extra }) => {
    const cards = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, display: `Card ${id}`, refs: [{ role: 'target' as const, ref: { id } }] }));
    const take = (more: object): EnrichedActionMetadata => ({
      name: 'take',
      prompt: 'Take a card',
      // A second pick with a real choice, or the action is sent as it starts.
      selections: [
        { name: 'card', type: 'element', prompt: 'Which card?', validElements: cards, ...more },
        { name: 'face', type: 'choice', prompt: 'Which way up?', choices: [{ value: 'up', display: 'Face up' }, { value: 'down', display: 'Face down' }] },
      ],
    });
    const offering = () => h('div', { class: 'my-board' }, cards.map((card) => h('button', { ...anchorAttrs(card.refs[0]!.ref), ...candidateAttrs(card.display) })));
    const plain = mountDock({ metadata: { take: take({}) }, board: createBoardInteraction(), boardSlot: offering });
    await plain.controller.start('take');
    await flush();
    expect(shown(plain.wrapper), 'the board takes a plain pick of these cards').toBe(false);

    const { wrapper, controller } = mountDock({ metadata: { take: take(extra) }, board: createBoardInteraction(), boardSlot: offering });
    await controller.start('take');
    await flush();
    expect(shown(wrapper)).toBe(true);
  });

  it('keeps the saved choice when Actions is pressed while the panel is held open', async () => {
    const { wrapper } = mountDock({ props: { boardFailed: true } });
    await flush();
    await actionsControl(wrapper).trigger('click');
    await flush();
    expect(shown(wrapper)).toBe(true);
    expect(saved()).toBeNull();
  });

  it('keeps an ON panel ON after the pick resolves, and hides X only while it is held open', async () => {
    const { wrapper, controller } = mountDock();
    await actionsControl(wrapper).trigger('click');
    await flush();
    expect(closeButton(wrapper).exists()).toBe(true);
    await controller.start('move');
    await flush();
    expect(closeButton(wrapper).exists()).toBe(false);
    controller.cancel();
    await flush();
    expect(shown(wrapper)).toBe(true);
    expect(closeButton(wrapper).exists()).toBe(true);
  });
});

describe('the keyboard keeps its place', () => {
  it('lands focus on Actions when the panel closes under a focused control', async () => {
    const { wrapper } = mountDock({ attach: true });
    await actionsControl(wrapper).trigger('click');
    await flush();
    const inside = wrapper.get('[data-testid="bs-action-panel"] button').element as HTMLElement;
    inside.focus();

    await closeButton(wrapper).trigger('click');
    await flush();
    expect(shown(wrapper)).toBe(false);
    expect(document.activeElement).toBe(actionsControl(wrapper).element);
  });

  it('leaves focus where it is when the panel opens by itself', async () => {
    const { wrapper, controller } = mountDock({ attach: true });
    await flush();
    const board = wrapper.get('.my-board').element as HTMLElement;
    board.tabIndex = -1;
    board.focus();

    await controller.start('move');
    await flush();
    expect(shown(wrapper)).toBe(true);
    expect(document.activeElement).toBe(board);
  });
});
