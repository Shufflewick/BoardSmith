// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import ActionPanel from './ActionPanel.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';
import { stubActionController } from './action-panel-controller.test-helper.js';

describe('ActionPanel smoke test', () => {
  it('mounts a real SFC in jsdom and produces DOM', () => {
    const controller = stubActionController();

    const wrapper = mount(ActionPanel, {
      global: {
        provide: {
          [GAME_CONTEXT_KEYS.actionController as symbol]: controller,
        },
      },
      props: {
        availableActions: [],
        isMyTurn: true,
      },
    });

    expect(wrapper.exists()).toBe(true);

    expect(wrapper.element.children.length).toBeGreaterThan(0);
  });
});
