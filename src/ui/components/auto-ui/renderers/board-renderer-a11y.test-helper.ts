import { mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import type { Component } from 'vue';
import {
  createBoardInteraction,
  provideBoardInteraction,
} from '../../../composables/useBoardInteraction.js';
import type { BoardInteraction } from '../../../composables/useBoardInteraction.js';
import type { GameElement } from '../auto-ui-helpers.js';

// The interaction key is a non-exported Symbol, so a parent provides it; attached for document.activeElement.
export function mountBoardRenderer(
  component: Component,
  element: GameElement,
  interaction: BoardInteraction = createBoardInteraction(),
) {
  const Wrapper = defineComponent({
    setup() {
      provideBoardInteraction(interaction);
    },
    render() {
      return h(component, { element });
    },
  });
  return {
    wrapper: mount(Wrapper, { attachTo: document.body }),
    interaction,
  };
}
