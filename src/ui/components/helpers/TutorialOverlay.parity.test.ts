// @vitest-environment jsdom
// No literal element-anchor attribute may appear here: anchors must come from useSelectable or anchorAttrs.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, computed, h, nextTick, ref } from 'vue';
import TutorialOverlay from './TutorialOverlay.vue';
import {
  createBoardInteraction,
  provideBoardInteraction,
  anchorAttrs,
  tryUseBoardInteraction,
} from '../../composables/useBoardInteraction.js';
import { useSelectable } from '../../composables/useSelectable.js';
import type { ElementRef } from '../../composables/useBoardInteraction.js';
import type { Annotation } from '../../../engine/tutorial/types.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

vi.stubGlobal(
  'matchMedia',
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);

vi.stubGlobal(
  'ResizeObserver',
  vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })),
);

function makeGameState(content: Annotation[]) {
  return ref({ state: { tutorial: { stepId: 'step1', content } } });
}

const MinimalAutoUIRenderer = defineComponent({
  name: 'MinimalAutoUIRenderer',
  setup() {
    const boardInteraction = tryUseBoardInteraction();
    const identity = (): ElementRef => ({ notation: 'd4' });
    const isSelectable = computed(() => false);
    const isDisabled = computed(() => false);
    const { attrs } = useSelectable(
      identity,
      boardInteraction ?? null,
      isSelectable,
      isDisabled,
    );
    return () => h('div', attrs.value);
  },
});

const MinimalCustomUIRenderer = defineComponent({
  name: 'MinimalCustomUIRenderer',
  setup() {
    const identity: ElementRef = { notation: 'd4' };
    const elementAnchorAttrs = anchorAttrs(identity);
    return () => h('div', elementAnchorAttrs);
  },
});

function buildAutoUIWrapper(content: Annotation[]) {
  const gameState = makeGameState(content);
  const fixture = document.createElement('div');
  fixture.setAttribute('data-parity-fixture', 'autoui');
  document.body.appendChild(fixture);

  const WrapperComponent = defineComponent({
    name: 'AutoUIFixture',
    setup() {
      const boardInteraction = createBoardInteraction();
      provideBoardInteraction(boardInteraction);
      return () =>
        h('div', { class: 'shell-wrapper' }, [
          h('div', { class: 'boardregion', style: 'position:relative' }, [
            h(MinimalAutoUIRenderer),
            h(TutorialOverlay),
          ]),
          // Outside .boardregion like the real Action Panel, so the overlay must query the whole document.
          h('button', { 'data-bs-action': 'move' }, 'Move'),
        ]);
    },
  });

  const wrapper = mount(WrapperComponent, {
    global: {
      provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState },
      stubs: { Teleport: true },
    },
    attachTo: fixture,
  });

  return { wrapper, fixture };
}

function buildCustomUIWrapper(content: Annotation[]) {
  const gameState = makeGameState(content);
  const fixture = document.createElement('div');
  fixture.setAttribute('data-parity-fixture', 'custom');
  document.body.appendChild(fixture);

  const WrapperComponent = defineComponent({
    name: 'CustomUIFixture',
    setup() {
      // No provideBoardInteraction: a custom UI using anchorAttrs gets annotations without it.
      return () =>
        h('div', { class: 'shell-wrapper' }, [
          h('div', { class: 'boardregion', style: 'position:relative' }, [
            h(MinimalCustomUIRenderer),
            h(TutorialOverlay),
          ]),
          h('button', { 'data-bs-action': 'move' }, 'Move'),
        ]);
    },
  });

  const wrapper = mount(WrapperComponent, {
    global: {
      provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState },
      stubs: { Teleport: true },
    },
    attachTo: fixture,
  });

  return { wrapper, fixture };
}

function cleanupFixtures() {
  document
    .querySelectorAll('[data-parity-fixture]')
    .forEach((el) => el.parentNode?.removeChild(el));
  document
    .querySelectorAll('.boardregion')
    .forEach((el) => el.parentNode?.removeChild(el));
}

describe('TutorialOverlay — dual-path parity (criterion #3)', () => {
  beforeEach(cleanupFixtures);
  afterEach(cleanupFixtures);

  describe(
    'AutoUI renderer path — anchor from useSelectable (shared by all 8 built-in renderers)',
    () => {
      it(
        'element target: resolves anchor from useSelectable → ring rendered + bubble "Move here"',
        async () => {
          const { wrapper } = buildAutoUIWrapper([
            { text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } },
          ]);
          await nextTick();

          expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
          expect(wrapper.text()).toContain('Move here');
        },
      );

      it(
        'action target: resolves data-bs-action anchor → ring rendered + bubble text',
        async () => {
          const { wrapper } = buildAutoUIWrapper([
            { text: 'Click Move', target: { kind: 'action', actionName: 'move' } },
          ]);
          await nextTick();

          expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
          expect(wrapper.text()).toContain('Click Move');
        },
      );
    },
  );

  describe(
    'Custom-UI path — anchor from anchorAttrs directly (no annotation-specific method)',
    () => {
      it(
        'element target: resolves anchor from anchorAttrs → ring rendered + bubble "Move here"',
        async () => {
          const { wrapper } = buildCustomUIWrapper([
            { text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } },
          ]);
          await nextTick();

          expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
          expect(wrapper.text()).toContain('Move here');
        },
      );

      it(
        'action target: resolves data-bs-action anchor → ring rendered + bubble text',
        async () => {
          const { wrapper } = buildCustomUIWrapper([
            { text: 'Click Move', target: { kind: 'action', actionName: 'move' } },
          ]);
          await nextTick();

          expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
          expect(wrapper.text()).toContain('Click Move');
        },
      );
    },
  );

  describe(
    'Cross-path equality — same step.content → identical result in both paths',
    () => {
      it(
        'element target: AutoUI bubble text === Custom-UI bubble text for the same step',
        async () => {
          const CONTENT: Annotation[] = [
            { text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } },
          ];

          const { wrapper: autoUI } = buildAutoUIWrapper(CONTENT);
          await nextTick();
          const { wrapper: customUI } = buildCustomUIWrapper(CONTENT);
          await nextTick();

          expect(autoUI.find('.bsg-tutorial-ring').exists()).toBe(true);
          expect(customUI.find('.bsg-tutorial-ring').exists()).toBe(true);

          const autoUIBubbles = autoUI.findAll('[role="status"]').map((w) => w.text());
          const customUIBubbles = customUI.findAll('[role="status"]').map((w) => w.text());
          expect(autoUIBubbles).toEqual(customUIBubbles);
          expect(autoUIBubbles[0]).toContain('Move here');
        },
      );

      it(
        'action target: AutoUI bubble text === Custom-UI bubble text for the same step',
        async () => {
          const CONTENT: Annotation[] = [
            { text: 'Click Move', target: { kind: 'action', actionName: 'move' } },
          ];

          const { wrapper: autoUI } = buildAutoUIWrapper(CONTENT);
          await nextTick();
          const { wrapper: customUI } = buildCustomUIWrapper(CONTENT);
          await nextTick();

          expect(autoUI.find('.bsg-tutorial-ring').exists()).toBe(true);
          expect(customUI.find('.bsg-tutorial-ring').exists()).toBe(true);

          const autoUIBubbles = autoUI.findAll('[role="status"]').map((w) => w.text());
          const customUIBubbles = customUI.findAll('[role="status"]').map((w) => w.text());
          expect(autoUIBubbles).toEqual(customUIBubbles);
          expect(autoUIBubbles[0]).toContain('Click Move');
        },
      );

      it(
        'BOTH element AND action targets: AutoUI === Custom-UI (criterion #2 × criterion #3)',
        async () => {
          const CONTENT: Annotation[] = [
            { text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } },
            { text: 'Click Move', target: { kind: 'action', actionName: 'move' } },
          ];

          const { wrapper: autoUI } = buildAutoUIWrapper(CONTENT);
          await nextTick();
          const { wrapper: customUI } = buildCustomUIWrapper(CONTENT);
          await nextTick();

          expect(autoUI.findAll('.bsg-tutorial-ring')).toHaveLength(2);
          expect(customUI.findAll('.bsg-tutorial-ring')).toHaveLength(2);

          const autoUIBubbles = autoUI.findAll('[role="status"]').map((w) => w.text());
          const customUIBubbles = customUI.findAll('[role="status"]').map((w) => w.text());
          expect(autoUIBubbles).toEqual(customUIBubbles);

          expect(autoUIBubbles.join(' ')).toContain('Move here');
          expect(autoUIBubbles.join(' ')).toContain('Click Move');
        },
      );
    },
  );
});
