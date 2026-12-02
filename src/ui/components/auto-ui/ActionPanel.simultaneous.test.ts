// @vitest-environment jsdom

import { describe, it, expect, vi } from 'vitest';
import { ref, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import ActionPanel from './ActionPanel.vue';
import { useActionController } from '../../composables/useActionController.js';
import type { EnrichedActionMetadata } from '../../composables/useActionController.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

const noArgsAction: EnrichedActionMetadata = {
  name: 'confirm',
  prompt: 'Confirm',
  selections: [],
};

// isMyTurn true on a completed seat models a stale broadcast, the case the gate defends against.
function mountConfirmPanel(opts: { completed: boolean; sendAction: ReturnType<typeof vi.fn> }) {
  const controller = useActionController({
    sendAction: opts.sendAction,
    availableActions: ref(['confirm']),
    actionMetadata: ref({ confirm: noArgsAction }),
    isMyTurn: ref(true),
    autoFill: false,
    autoExecute: false,
  });

  const wrapper = mount(ActionPanel, {
    global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
    props: {
      availableActions: ['confirm'],
      isMyTurn: true,
      completed: opts.completed,
    },
  });

  return { wrapper, controller };
}

describe('ActionPanel executeAction — commit-leak gate on own completed flag (D27, SIM-04)', () => {
  it('CL-1: a completed seat cannot trigger executeAction (the leak is closed)', async () => {
    const sendAction = vi.fn().mockResolvedValue({ success: true });
    const { wrapper } = mountConfirmPanel({ completed: true, sendAction });

    const button = wrapper.get('[data-bs-action="confirm"]');
    await button.trigger('click');
    await nextTick();
    await nextTick();

    expect(sendAction).not.toHaveBeenCalled();
  });

  it('CL-2 (negative control): a NOT-yet-completed viewer CAN execute', async () => {
    const sendAction = vi.fn().mockResolvedValue({ success: true });
    const { wrapper } = mountConfirmPanel({ completed: false, sendAction });

    const button = wrapper.get('[data-bs-action="confirm"]');
    await button.trigger('click');
    await nextTick();
    await nextTick();

    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(sendAction).toHaveBeenCalledWith('confirm', {});
  });

  it('CL-3 (adversarial, repeat submit): a completed seat that clicks repeatedly emits ZERO executes', async () => {
    const sendAction = vi.fn().mockResolvedValue({ success: true });
    const { wrapper } = mountConfirmPanel({ completed: true, sendAction });
    const button = wrapper.get('[data-bs-action="confirm"]');

    await button.trigger('click');
    await button.trigger('click');
    await nextTick();
    await button.trigger('click');
    await nextTick();
    await button.trigger('click');
    await button.trigger('click');
    await nextTick();
    await nextTick();

    expect(sendAction).not.toHaveBeenCalled();
  });

  it('CL-4 (adversarial, mid-step completed flip): a click that races a completed:true update emits ZERO executes once the flip lands', async () => {
    const sendAction = vi.fn().mockResolvedValue({ success: true });
    const controller = useActionController({
      sendAction,
      availableActions: ref(['confirm']),
      actionMetadata: ref({ confirm: noArgsAction }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
    });

    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['confirm'], isMyTurn: true, completed: false },
    });

    expect(wrapper.find('[data-bs-action="confirm"]').exists()).toBe(true);

    await wrapper.setProps({ completed: true });
    await wrapper.get('[data-bs-action="confirm"]').trigger('click');
    await nextTick();
    await nextTick();

    expect(sendAction).not.toHaveBeenCalled();
  });
});
