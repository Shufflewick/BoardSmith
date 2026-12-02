// jsdom applies no stylesheet, so layout tests read the component's declared <style> text.
import { expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, type VueWrapper } from '@vue/test-utils';
import { nextTick, ref } from 'vue';

import ActionPanel from './ActionPanel.vue';
import { useActionController } from '../../composables/useActionController.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';
import type { EnrichedActionMetadata } from '../../composables/useActionControllerTypes.js';

// jsdom lays nothing out, so it has no `scrollIntoView`; the panel calls it on a refusal (#1159).
Element.prototype.scrollIntoView = vi.fn();

// autoFill and autoExecute off, so an editor stays on screen with its value unsubmitted.
export function panelsOver(actions: EnrichedActionMetadata[]) {
  const metadata: Record<string, EnrichedActionMetadata> = {};
  for (const action of actions) metadata[action.name] = action;
  const availableActions = ref(actions.map((a) => a.name));
  const sendAction = vi.fn().mockResolvedValue({ success: true });
  const controller = useActionController({
    sendAction,
    availableActions,
    actionMetadata: ref(metadata),
    isMyTurn: ref(true),
    autoFill: false,
    autoExecute: false,
    fetchPickChoices: vi.fn().mockResolvedValue({ success: true, choices: [] }),
  });

  const mountPanel = async () => {
    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      attachTo: document.body,
      props: {
        availableActions: availableActions.value,
        actionMetadata: metadata,
        isMyTurn: true,
      },
    });
    await nextTick();
    return wrapper;
  };

  return { controller, availableActions, mountPanel, sendAction };
}

export async function mountPanelAt(action: EnrichedActionMetadata) {
  const { controller, mountPanel, sendAction } = panelsOver([action]);
  void controller.start(action.name, {});
  await nextTick();
  return { wrapper: await mountPanel(), controller, sendAction };
}

export async function submitText(wrapper: VueWrapper, control: string, value: string): Promise<void> {
  await wrapper.find(`.text-input ${control}`).setValue(value);
  await wrapper.find('.text-input .done-button').trigger('click');
  await nextTick();
}

export async function submitNumber(wrapper: VueWrapper, value: number): Promise<void> {
  await wrapper.find('.number-input input[type="number"]').setValue(value);
  await wrapper.find('.number-input .done-button').trigger('click');
  await nextTick();
}

const PANEL_CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'ActionPanel.vue'),
  'utf-8',
);

// `.number-input` shares its rule with `.text-input`, so match within a selector list.
export function panelRuleFor(selector: string): string {
  const blocks = PANEL_CSS.matchAll(/(^|\n)([^\n{}][^{}]*?)\{([^{}]*)\}/g);
  for (const block of blocks) {
    // A CSS comment can sit on the same run as the selector list; take the text after it ends.
    const list = block[2]!.split('*/').pop() as string;
    if (list.split(',').map((one) => one.trim()).includes(selector)) return block[3]!;
  }
  expect.unreachable(`ActionPanel.vue has no \`${selector}\` rule`);
}
