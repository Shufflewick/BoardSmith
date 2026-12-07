// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { useActionController } from '../../composables/useActionController.js';
import type { EnrichedActionMetadata } from '../../composables/useActionController.js';
import ActionPanel from './ActionPanel.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';
import { documentHasFocus } from './document-has-focus.test-helper.js';
import { createAnimationEvents, type AnimationFrame } from '../../composables/useAnimationEvents.js';

documentHasFocus();

const twoChoiceAction: EnrichedActionMetadata = {
  name: 'enterWorld',
  prompt: 'Enter the world',
  selections: [
    { name: 'species', type: 'choice', prompt: 'Pick a species', choices: [
      { value: 'wolf', display: 'Wolf' },
      { value: 'hare', display: 'Hare' },
    ] },
    { name: 'region', type: 'choice', prompt: 'Pick a region', choices: [
      { value: 'north', display: 'North' },
      { value: 'south', display: 'South' },
    ] },
  ],
};

function mountPanel() {
  const sendAction = vi.fn().mockResolvedValue({ success: true });
  const controller = useActionController({
    sendAction,
    availableActions: ref(['enterWorld']),
    actionMetadata: ref({ enterWorld: twoChoiceAction }),
    isMyTurn: ref(true),
    autoFill: false,
    autoExecute: false,
  });

  // attachTo puts the panel in the real document, which document.activeElement needs.
  const wrapper = mount(ActionPanel, {
    attachTo: document.body,
    global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
    props: { availableActions: ['enterWorld'], isMyTurn: true },
  });
  return { wrapper, controller, sendAction };
}

function focusDescription(): string {
  const el = document.activeElement;
  if (!el || el === document.body) return 'BODY';
  if (!el.isConnected) return 'DETACHED';
  return `${el.tagName}:${el.textContent?.trim() ?? ''}`;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('focus after each step of a chained action', () => {
  it('lands on a connected, operable control when the action opens', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();

    await controller.start('enterWorld');
    await nextTick();
    await nextTick();

    expect(focusDescription()).not.toBe('BODY');
    expect(focusDescription()).not.toBe('DETACHED');
    expect(wrapper.element.contains(document.activeElement)).toBe(true);
    wrapper.unmount();
  });

  it('follows the panel to the next selection instead of stranding', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();
    await controller.start('enterWorld');
    await nextTick();
    await nextTick();

    expect(focusDescription()).toContain('Wolf');

    await controller.fill('species', 'wolf');
    await nextTick();
    await nextTick();

    expect(focusDescription()).not.toBe('BODY');
    expect(focusDescription()).not.toBe('DETACHED');
    expect(wrapper.element.contains(document.activeElement)).toBe(true);
    expect(focusDescription()).toContain('North');
    wrapper.unmount();
  });

  it('does not yank focus away from a control the user deliberately moved to', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();
    await controller.start('enterWorld');
    await nextTick();
    await nextTick();

    const outside = document.createElement('button');
    outside.textContent = 'Elsewhere';
    document.body.appendChild(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    await controller.fill('species', 'wolf');
    await nextTick();
    await nextTick();

    expect(document.activeElement).toBe(outside);
    wrapper.unmount();
  });
});

describe('focus when the panel returns to its idle list', () => {
  it('lands on the action\'s own button rather than the body', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();
    await controller.start('enterWorld');
    await nextTick();
    await nextTick();
    await controller.fill('species', 'wolf');
    await nextTick();
    await nextTick();

    controller.cancel();
    await nextTick();
    await nextTick();

    expect(focusDescription()).not.toBe('BODY');
    expect(focusDescription()).not.toBe('DETACHED');
    expect(wrapper.element.contains(document.activeElement)).toBe(true);
    expect(focusDescription()).toContain('Enter World');
    wrapper.unmount();
  });
});

describe('a six-selection action, the shape the report measured', () => {
  const sixStep: EnrichedActionMetadata = {
    name: 'create',
    prompt: 'Create a survivor',
    selections: Array.from({ length: 6 }, (_, i) => ({
      name: `step${i}`,
      type: 'choice' as const,
      prompt: `Choose ${i}`,
      choices: [
        { value: `a${i}`, display: `A${i}` },
        { value: `b${i}`, display: `B${i}` },
      ],
    })),
  };

  it('never strands focus across all seven transitions', async () => {
    const sendAction = vi.fn().mockResolvedValue({ success: true });
    const controller = useActionController({
      sendAction,
      availableActions: ref(['create']),
      actionMetadata: ref({ create: sixStep }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
    });
    const wrapper = mount(ActionPanel, {
      attachTo: document.body,
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['create'], isMyTurn: true },
    });
    await nextTick();

    const observed: string[] = [];

    await controller.start('create');
    await nextTick();
    await nextTick();
    observed.push(focusDescription());

    for (let i = 0; i < 6; i++) {
      await controller.fill(`step${i}`, `a${i}`);
      await nextTick();
      await nextTick();
      observed.push(focusDescription());
    }

    expect(observed).toHaveLength(7);
    expect(observed.filter((f) => f === 'BODY')).toEqual([]);
    expect(observed.filter((f) => f === 'DETACHED')).toEqual([]);
    wrapper.unmount();
  });
});

// An unfocused document has focus on body by definition; repairing it would steal focus from the host page.
describe('a document that does not have focus (#649)', () => {
  let focus: MockInstance<() => void>;
  beforeEach(() => {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    focus = vi.spyOn(HTMLElement.prototype, 'focus');
  });
  afterEach(() => {
    focus.mockRestore();
  });

  it('leaves focus alone when the available actions change', async () => {
    const { wrapper } = mountPanel();
    await nextTick();

    await wrapper.setProps({ availableActions: ['enterWorld', 'rest'] });
    await nextTick();
    await nextTick();

    expect(focus).not.toHaveBeenCalled();
    expect(focusDescription()).toBe('BODY');
    wrapper.unmount();
  });

  it('leaves focus alone when the step changes', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();

    await controller.start('enterWorld');
    await nextTick();
    await nextTick();

    expect(focus).not.toHaveBeenCalled();
    expect(focusDescription()).toBe('BODY');
    wrapper.unmount();
  });

  it('repairs a skipped stranding when the window regains focus', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();

    await controller.start('enterWorld');
    await nextTick();
    await nextTick();
    expect(focus).not.toHaveBeenCalled();

    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));

    expect(focusDescription()).toContain('Wolf');
    wrapper.unmount();
  });

  // Focusing a button under a press scrolled the bar to its top and the press lost its click (#1473).
  it('leaves focus to a pointer press that gives the window focus back', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();
    await controller.start('enterWorld');
    await nextTick();
    await nextTick();

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));

    expect(focus).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('does not move focus on a window focus when no repair was skipped', async () => {
    const { wrapper } = mountPanel();
    await nextTick();

    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));

    expect(focus).not.toHaveBeenCalled();
    expect(focusDescription()).toBe('BODY');
    wrapper.unmount();
  });

  it('does not move focus the player put somewhere else before coming back', async () => {
    const { wrapper, controller } = mountPanel();
    await nextTick();
    await controller.start('enterWorld');
    await nextTick();
    await nextTick();

    const outside = document.createElement('button');
    document.body.appendChild(outside);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    outside.focus();
    window.dispatchEvent(new Event('focus'));

    expect(document.activeElement).toBe(outside);
    wrapper.unmount();
  });

  it('stops listening for window focus when the panel unmounts', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { wrapper } = mountPanel();
    const added = add.mock.calls.filter(([type]) => type === 'focus');
    expect(added).toHaveLength(1);

    wrapper.unmount();

    expect(remove.mock.calls.filter(([type]) => type === 'focus')).toEqual([['focus', added[0][1]]]);
    add.mockRestore();
    remove.mockRestore();
  });
});

describe('a step whose choices are still loading (#653)', () => {
  it('lands on the first choice once they arrive, not on cancel', async () => {
    let answer!: () => void;
    const fetchPickChoices = vi.fn(() => new Promise<{ success: true; choices: { value: string; display: string }[] }>((resolve) => {
      answer = () => resolve({ success: true, choices: [
        { value: 'wolf', display: 'Wolf' },
        { value: 'hare', display: 'Hare' },
      ] });
    }));
    const fetched: EnrichedActionMetadata = {
      name: 'enterWorld',
      prompt: 'Enter the world',
      selections: [{ name: 'species', type: 'choice', prompt: 'Pick a species' }],
    };
    const controller = useActionController({
      sendAction: vi.fn().mockResolvedValue({ success: true }),
      availableActions: ref(['enterWorld']),
      actionMetadata: ref({ enterWorld: fetched }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
      fetchPickChoices,
    });
    const wrapper = mount(ActionPanel, {
      attachTo: document.body,
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['enterWorld'], isMyTurn: true },
    });
    await nextTick();

    void controller.start('enterWorld');
    await nextTick();
    await nextTick();
    expect(fetchPickChoices).toHaveBeenCalled();
    expect(focusDescription()).not.toContain('✕');

    answer();
    await vi.waitFor(() => expect(focusDescription()).toContain('Wolf'));
    wrapper.unmount();
  });
});

describe('focus when the panel comes back after an animated move (#1970)', () => {
  const restAction: EnrichedActionMetadata = { name: 'rest', prompt: 'Rest', selections: [] };

  function mountAnimatedPanel() {
    const frame = ref<AnimationFrame | undefined>(undefined);
    const animationEvents = createAnimationEvents({ frame: () => frame.value });
    const availableActions = ref(['enterWorld']);
    const controller = useActionController({
      sendAction: vi.fn().mockResolvedValue({ success: true }),
      availableActions,
      actionMetadata: ref({ enterWorld: twoChoiceAction, rest: restAction }),
      isMyTurn: ref(true),
      animationEvents,
      autoFill: false,
      autoExecute: false,
    });
    const wrapper = mount(ActionPanel, {
      attachTo: document.body,
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: availableActions.value, isMyTurn: true },
    });
    async function moveWithAnimation(): Promise<void> {
      frame.value = { animationEvents: [{ id: 1, type: 'monster-flip', data: {} }] };
      availableActions.value = ['rest', 'enterWorld'];
      await wrapper.setProps({ availableActions: availableActions.value });
      await nextTick();
      await nextTick();
    }
    return { wrapper, animationEvents, moveWithAnimation };
  }

  it('moves focus stranded by the move to the first action once the panel returns', async () => {
    const { wrapper, animationEvents, moveWithAnimation } = mountAnimatedPanel();
    await nextTick();
    wrapper.get<HTMLButtonElement>('.action-panel button').element.focus();
    expect(focusDescription()).toContain('Enter World');

    await moveWithAnimation();
    expect(wrapper.find('.action-panel-pending').exists()).toBe(true);
    expect(focusDescription()).toBe('BODY');

    animationEvents.skipAll();
    await nextTick();
    await nextTick();

    expect(wrapper.find('.action-panel-pending').exists()).toBe(false);
    expect(focusDescription()).toContain('Rest');
    wrapper.unmount();
  });

  it('leaves focus the player moved elsewhere during the animation', async () => {
    const { wrapper, animationEvents, moveWithAnimation } = mountAnimatedPanel();
    await nextTick();
    await moveWithAnimation();

    const outside = document.createElement('button');
    outside.textContent = 'Elsewhere';
    document.body.appendChild(outside);
    outside.focus();

    animationEvents.skipAll();
    await nextTick();
    await nextTick();

    expect(wrapper.find('.action-panel-pending').exists()).toBe(false);
    expect(document.activeElement).toBe(outside);
    wrapper.unmount();
  });
});
