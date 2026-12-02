// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, nextTick, provide, ref } from 'vue';
import { useActionController } from '../../composables/useActionController.js';
import type { EnrichedActionMetadata } from '../../composables/useActionController.js';
import ActionPanel from './ActionPanel.vue';
import DisabledReasonTooltip from '../helpers/DisabledReasonTooltip.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';
import {
  createBoardInteraction,
  provideBoardInteraction,
} from '../../composables/useBoardInteraction.js';
import {
  hideDisabledReason,
  DISABLED_TOOLTIP_ID,
} from '../../composables/useDisabledReasonTooltip.js';

const march: EnrichedActionMetadata = {
  name: 'march',
  prompt: 'March',
  selections: [
    {
      name: 'direction',
      type: 'choice',
      prompt: 'Which way?',
      choices: [
        { value: 'north', display: 'North', disabled: 'A ravine blocks your way.' },
        { value: 'south', display: 'South', disabled: 'The sea blocks your way.' },
      ],
    },
  ],
};

const rest: EnrichedActionMetadata = { name: 'rest', prompt: 'Rest', selections: [] };

function mountShell() {
  const sendAction = vi.fn().mockResolvedValue({ success: true });
  let controller!: ReturnType<typeof useActionController>;

  const Harness = defineComponent({
    components: { ActionPanel, DisabledReasonTooltip },
    setup() {
      provideBoardInteraction(createBoardInteraction());
      controller = useActionController({
        sendAction,
        availableActions: ref(['march', 'rest']),
        actionMetadata: ref({ march, rest }),
        isMyTurn: ref(true),
        autoFill: false,
        autoExecute: false,
      });
      provide(GAME_CONTEXT_KEYS.actionController, controller);
      return { march, rest };
    },
    template: `<div><ActionPanel :available-actions="['march', 'rest']" :player-seat="1"
      :is-my-turn="true" :action-metadata="{ march, rest }"
      :disabled-actions="{ rest: 'You are not tired.' }" /><DisabledReasonTooltip /></div>`,
  });

  const wrapper = mount(Harness, { attachTo: document.body });
  return { wrapper, controller };
}

const bubbleText = (): string | null =>
  document.getElementById(DISABLED_TOOLTIP_ID)?.textContent?.trim() ?? null;

function clickWithPointer(el: HTMLElement): void {
  el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  el.dispatchEvent(new Event('click', { bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = '';
  hideDisabledReason();
});

describe('the disabled-reason bubble after a verb is taken (#261)', () => {
  it('is gone once the pointer has left and another verb has been taken', async () => {
    const { wrapper, controller } = mountShell();
    await nextTick();
    await wrapper.find('[data-bs-unavailable-toggle]').trigger('click');

    const disabledVerb = wrapper.find('[data-bs-action="rest"]').element as HTMLElement;
    disabledVerb.dispatchEvent(new Event('mouseenter'));
    await nextTick();
    expect(bubbleText()).toContain('You are not tired.');

    disabledVerb.dispatchEvent(new Event('mouseleave'));
    clickWithPointer(wrapper.find('[data-bs-action="march"]').element as HTMLElement);
    await nextTick();
    await nextTick();
    await nextTick();

    expect(controller.currentAction.value).toBe('march');
    const directions = wrapper.findAll('.choice-btn').map(b => b.text());
    expect(directions).toEqual(['North', 'South']);

    expect(bubbleText()).toBe(null);
    wrapper.unmount();
  });
});
