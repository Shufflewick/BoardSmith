// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { h, nextTick, ref, type Ref } from 'vue';
import PlayShell from './PlayShell.vue';
import { GAME_CONTEXT_KEYS } from '../composables/useGameContext.js';
import { useActionController } from '../composables/useActionController.js';
import type { EnrichedActionMetadata } from '../composables/useActionControllerTypes.js';
import type { UseActionControllerReturn } from '../composables/useActionControllerTypes.js';

class PanelResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}
beforeEach(() => vi.stubGlobal('ResizeObserver', PanelResizeObserver));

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
  minimized: () => boolean;
}

function mountDock(props: Record<string, unknown> = {}, attach = false): Mounted {
  const enumerated = ref([...ACTIONS]);
  const controller = useActionController({
    sendAction: async () => ({ success: true }),
    availableActions: enumerated,
    actionMetadata: ref(METADATA),
    isMyTurn: ref(true),
  });
  const wrapper = mount(PlayShell, {
    props: {
      boardFailed: false,
      players: [{ seat: 0, name: 'Ivy' }, { seat: 1, name: 'Rook' }],
      playerSeat: 0,
      messages: [],
      mayAct: true,
      availableActions: ACTIONS,
      actionMetadata: METADATA,
      panelToken: { name: 'Ivy', seat: 0 },
      actionBarMinimized: false,
      'onUpdate:actionBarMinimized': (value: boolean) => wrapper.setProps({ actionBarMinimized: value }),
      ...props,
    },
    slots: {
      board: () => h('div', { class: 'my-board' }, 'board'),
      controls: () => h('button', { class: 'my-controls' }, 'More'),
    },
    ...(attach ? { attachTo: document.body } : {}),
    global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
  });
  mounted.push(wrapper);
  return {
    wrapper,
    controller,
    enumerated,
    minimized: () => wrapper.props('actionBarMinimized') as boolean,
  };
}

const toggle = (wrapper: VueWrapper) => wrapper.get('[data-testid="bs-actionbar-toggle"]');
const collapsed = (wrapper: VueWrapper) =>
  wrapper.get('[data-testid="bs-actionbar"]').classes().includes('collapsed');
const offered = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-bs-action]').map((button) => button.attributes('data-bs-action'));

describe('the bar carries the sidebar rail\'s own gesture', () => {
  it('offers one toggle, on the bar, saying the bar is open', () => {
    const { wrapper } = mountDock();
    expect(wrapper.findAll('[data-testid="bs-actionbar-toggle"]')).toHaveLength(1);
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('true');
    expect(toggle(wrapper).attributes('aria-label')).toBe('Collapse action bar');
  });

  it('hands the preference to the adapter rather than keeping it', async () => {
    const { wrapper } = mountDock();
    await toggle(wrapper).trigger('click');
    expect(wrapper.emitted('update:actionBarMinimized')).toEqual([[true]]);
  });

  it('collapses the bar when the adapter says the player minimized it', async () => {
    const { wrapper } = mountDock({ actionBarMinimized: true });
    await flush();
    expect(collapsed(wrapper)).toBe(true);
    expect(wrapper.classes()).toContain('action-bar-collapsed');
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('false');
    expect(toggle(wrapper).attributes('aria-label')).toBe('Show actions, your move');
  });

  it('takes the panel away when collapsed and puts it back when expanded', async () => {
    const { wrapper } = mountDock({ actionBarMinimized: true });
    await flush();
    expect(wrapper.find('[data-testid="bs-action-panel"]').exists()).toBe(false);
    await wrapper.setProps({ actionBarMinimized: false });
    await flush();
    expect(wrapper.find('[data-testid="bs-action-panel"]').exists()).toBe(true);
  });

  it('keeps the controls menu and nothing else on the thin line (#1439)', async () => {
    const { wrapper } = mountDock({ actionBarMinimized: true, prompt: 'Walk one sector' });
    await flush();
    expect(wrapper.find('.my-controls').exists()).toBe(true);
    expect(wrapper.find('[data-testid="bs-actionbar"] .turn-token').exists()).toBe(false);
    expect(wrapper.get('[data-testid="bs-actionbar"]').text()).not.toContain('Walk one sector');
  });

  it('marks the toggle when the game is waiting on this seat, and not otherwise', async () => {
    const waiting = mountDock({ actionBarMinimized: true });
    await flush();
    expect(waiting.wrapper.find('[data-testid="bs-actionbar-attention"]').exists()).toBe(true);

    const idle = mountDock({ actionBarMinimized: true, mayAct: false });
    await flush();
    expect(idle.wrapper.find('[data-testid="bs-actionbar-attention"]').exists()).toBe(false);
    expect(toggle(idle.wrapper).attributes('aria-label')).toBe('Show actions');
  });

  it('marks nothing while the bar is open', async () => {
    const { wrapper } = mountDock();
    await flush();
    expect(wrapper.find('[data-testid="bs-actionbar-attention"]').exists()).toBe(false);
  });
});

describe('a minimized bar never strands the player', () => {
  async function asked(): Promise<Mounted> {
    const shell = mountDock({ actionBarMinimized: true });
    await flush();
    expect(collapsed(shell.wrapper), 'the bar did not start down').toBe(true);
    await shell.controller.start('move');
    await flush();
    expect(collapsed(shell.wrapper), 'the bar stayed down while a question was open').toBe(false);
    return shell;
  }

  it('opens itself when an action starts, without forgetting the preference', async () => {
    const { wrapper, minimized } = await asked();
    expect(wrapper.find('[data-testid="bs-action-panel"]').exists()).toBe(true);
    expect(minimized()).toBe(true);
  });

  it('goes back down of its own accord when the action resolves', async () => {
    const { wrapper, controller } = await asked();
    controller.cancel();
    await flush();
    expect(collapsed(wrapper)).toBe(true);
  });

  async function pushDownAgain(wrapper: VueWrapper): Promise<void> {
    await toggle(wrapper).trigger('click');
    await flush();
    expect(collapsed(wrapper), 'the toggle was dead while a question was open').toBe(true);
  }

  it('keeps the toggle live mid-action, so the control is never dead', async () => {
    const { wrapper, controller } = await asked();
    await pushDownAgain(wrapper);
    expect(controller.currentAction.value).toBe('move');
  });

  it('opens again for the NEXT question, not just the first', async () => {
    const { wrapper, controller } = await asked();
    await pushDownAgain(wrapper);

    controller.cancel();
    await flush();
    await controller.start('rest');
    await flush();
    expect(collapsed(wrapper)).toBe(false);
  });

  it('opens again when the SAME action starts again inside one flush (#384)', async () => {
    const { wrapper, controller } = await asked();
    await pushDownAgain(wrapper);

    // The finished move clears and restarts before Vue flushes, so the watcher never sees the name change.
    controller.cancel();
    await controller.start('move');
    await flush();
    expect(collapsed(wrapper)).toBe(false);
  });

  it('leaves the bar alone when the player never minimized it', async () => {
    const { wrapper, controller, minimized } = mountDock();
    await flush();
    await controller.start('move');
    await flush();
    expect(collapsed(wrapper)).toBe(false);
    controller.cancel();
    await flush();
    expect(collapsed(wrapper)).toBe(false);
    expect(minimized()).toBe(false);
  });
});

describe('a game may keep a put-down bar down when an action starts (#1519)', () => {
  it('leaves the bar down for a question, with the mark saying it is this seat\'s move', async () => {
    const { wrapper, controller } = mountDock({ actionBarMinimized: true, actionBarOpensForActions: false });
    await flush();
    await controller.start('move');
    await flush();
    expect(collapsed(wrapper), 'the bar opened itself over the game\'s opt-out').toBe(true);
    expect(wrapper.find('[data-testid="bs-actionbar-attention"]').exists()).toBe(true);
    expect(controller.currentAction.value).toBe('move');
  });

  it('follows the game changing its mind with a question already open', async () => {
    const { wrapper, controller } = mountDock({ actionBarMinimized: true, actionBarOpensForActions: false });
    await flush();
    await controller.start('move');
    await flush();
    await wrapper.setProps({ actionBarOpensForActions: true });
    await flush();
    expect(collapsed(wrapper), 'the open question stayed hidden after the game let the bar open').toBe(false);
    await wrapper.setProps({ actionBarOpensForActions: false });
    await flush();
    expect(collapsed(wrapper), 'the bar stayed up after the game asked it to stay down').toBe(true);
  });

  it('opens when the player opens it, and stays down once they put it down again', async () => {
    const { wrapper, controller } = mountDock({ actionBarMinimized: true, actionBarOpensForActions: false });
    await flush();
    await controller.start('move');
    await flush();
    await toggle(wrapper).trigger('click');
    await flush();
    expect(wrapper.find('[data-testid="bs-action-panel"]').exists()).toBe(true);
    await toggle(wrapper).trigger('click');
    controller.cancel();
    await controller.start('rest');
    await flush();
    expect(collapsed(wrapper)).toBe(true);
  });
});

describe('the keyboard keeps its place', () => {
  it('is a real button, so it is tabbable and answers Enter and Space itself', () => {
    const { wrapper } = mountDock();
    const el = toggle(wrapper).element as HTMLButtonElement;
    expect(el.tagName).toBe('BUTTON');
    expect(el.type).toBe('button');
    expect(el.hasAttribute('tabindex')).toBe(false);
    expect(el.getAttribute('aria-controls')).toBe('bs-actionbar');
    expect(wrapper.get('[data-testid="bs-actionbar"]').attributes('id')).toBe('bs-actionbar');
  });

  it('lands focus on the toggle when the bar closes under a focused control', async () => {
    const { wrapper, controller } = mountDock({ actionBarMinimized: true }, true);
    await flush();
    await controller.start('move');
    await flush();

    const inside = wrapper.get('[data-testid="bs-action-panel"] button').element as HTMLElement;
    inside.focus();
    expect(document.activeElement).toBe(inside);

    controller.cancel();
    await flush();
    expect(collapsed(wrapper)).toBe(true);
    expect(document.activeElement).toBe(toggle(wrapper).element);
  });

  it('leaves focus where it is when the bar opens itself', async () => {
    const { wrapper, controller } = mountDock({ actionBarMinimized: true }, true);
    await flush();
    const board = wrapper.get('.my-board').element as HTMLElement;
    board.tabIndex = -1;
    board.focus();

    await controller.start('move');
    await flush();
    expect(collapsed(wrapper)).toBe(false);
    expect(document.activeElement).toBe(board);
  });
});

describe('the board region reserves the line only for the player\'s own toggle (#1518)', () => {
  it('follows the preference, not a question opening the bar over it', async () => {
    const { wrapper, controller } = mountDock({ actionBarMinimized: true });
    await flush();
    expect(wrapper.classes()).toContain('action-bar-minimized');
    await controller.start('move');
    await flush();
    expect(collapsed(wrapper)).toBe(false);
    expect(wrapper.classes(), 'a question opening the bar changed the reserve, which refits the board').toContain('action-bar-minimized');
    await toggle(wrapper).trigger('click');
    await flush();
    expect(collapsed(wrapper)).toBe(true);
    expect(wrapper.classes(), 'pushing down a bar opened for a question lost the preference').toContain('action-bar-minimized');
    await toggle(wrapper).trigger('click');
    await flush();
    expect(wrapper.classes()).not.toContain('action-bar-minimized');
  });
});

describe('minimizing is a view preference and nothing more', () => {
  it('changes neither the enumerated actions nor the action in progress', async () => {
    const { wrapper, controller, enumerated } = mountDock();
    await flush();
    const before = offered(wrapper);
    expect(before).toEqual(ACTIONS);

    await toggle(wrapper).trigger('click');
    await flush();
    expect(enumerated.value).toEqual(ACTIONS);
    expect(controller.currentAction.value).toBeNull();

    await toggle(wrapper).trigger('click');
    await flush();
    expect(offered(wrapper)).toEqual(before);
  });
});
