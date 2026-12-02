// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { ref, nextTick } from 'vue';
import TutorialOverlay from './TutorialOverlay.vue';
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

function makeGameState(content?: Annotation[]) {
  return ref({
    state: {
      tutorial: content
        ? { stepId: 'step1', content }
        : { stepId: 'step1' },
    },
  });
}

function mountOverlay(
  content: Annotation[] | undefined,
  extraHtml = '',
) {
  const gameState = makeGameState(content);

  const fixture = document.createElement('div');
  fixture.className = 'boardregion';
  fixture.style.position = 'relative';
  fixture.innerHTML = extraHtml;
  document.body.appendChild(fixture);

  const wrapper = mount(TutorialOverlay, {
    global: {
      provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState },
      stubs: { Teleport: true },
    },
    attachTo: fixture,
  });

  return { wrapper, fixture, gameState };
}

describe('TutorialOverlay', () => {
  beforeEach(() => {
    document
      .querySelectorAll('.boardregion')
      .forEach((el) => el.parentNode?.removeChild(el));
  });

  describe('element target (notation)', () => {
    it('renders a bubble with the annotation text', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } }],
        '<div data-bs-el-notation="d4"></div>',
      );
      await nextTick();

      const text = wrapper.text();
      expect(text).toContain('Move here');
    });

    it('renders a ring when the anchor element exists in the DOM', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } }],
        '<div data-bs-el-notation="d4"></div>',
      );
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
    });

    it('calls getBoundingClientRect on the resolved d4 anchor element', async () => {
      const gameState = makeGameState([
        { text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } },
      ]);

      const fixture = document.createElement('div');
      fixture.className = 'boardregion';
      fixture.style.position = 'relative';
      fixture.innerHTML = '<div data-bs-el-notation="d4"></div>';
      document.body.appendChild(fixture);

      const stubEl = fixture.querySelector('[data-bs-el-notation="d4"]') as Element;
      const rectSpy = vi.spyOn(stubEl, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(10, 20, 40, 40),
      );

      const wrapper = mount(TutorialOverlay, {
        global: {
          provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState },
          stubs: { Teleport: true },
        },
        attachTo: fixture,
      });
      await nextTick();

      expect(rectSpy).toHaveBeenCalled();
      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
    });

    it('resolves by id taking precedence over notation', async () => {
      const { wrapper } = mountOverlay(
        [
          {
            text: 'Pick this piece',
            target: { kind: 'element', ref: { id: 42, notation: 'e2' } },
          },
        ],
        '<div data-bs-el-id="42"></div><div data-bs-el-notation="e2"></div>',
      );
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
    });
  });

  describe('null target (anchor absent from DOM)', () => {
    it('renders the bubble text in fallback mode (no throw)', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'No target here', target: { kind: 'element', ref: { notation: 'z9' } } }],
        '',
      );
      await nextTick();

      expect(() => wrapper.text()).not.toThrow();
      expect(wrapper.text()).toContain('No target here');
    });

    it('does NOT render a ring when anchor is absent', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'No target here', target: { kind: 'element', ref: { notation: 'z9' } } }],
        '',
      );
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(false);
    });
  });

  describe('no tutorial content', () => {
    it('renders zero markup when content is absent', async () => {
      const { wrapper } = mountOverlay(undefined);
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-overlay').exists()).toBe(false);
    });

    it('renders zero markup when content array is empty', async () => {
      const { wrapper } = mountOverlay([]);
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-overlay').exists()).toBe(false);
    });
  });

  describe('action target', () => {
    it('renders ring when data-bs-action stub is present', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'Click Move', target: { kind: 'action', actionName: 'move' } }],
        '<button data-bs-action="move">Move</button>',
      );
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
    });

    it('renders bubble-only when data-bs-action stub is absent', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'Click Move', target: { kind: 'action', actionName: 'move' } }],
        '',
      );
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(false);
      expect(wrapper.text()).toContain('Click Move');
    });
  });

  describe('panel target', () => {
    it('renders ring when data-bs-panel stub is present', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'Look here', target: { kind: 'panel' } }],
        '<div data-bs-panel></div>',
      );
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
    });

    it('renders bubble-only when data-bs-panel stub is absent', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'Look here', target: { kind: 'panel' } }],
        '',
      );
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(false);
      expect(wrapper.text()).toContain('Look here');
    });
  });

  describe('action target outside .boardregion (BL-01 guard — production topology)', () => {
    let shell: HTMLDivElement;
    let boardRegion: HTMLDivElement;

    beforeEach(() => {
      shell = document.createElement('div');
      boardRegion = document.createElement('div');
      boardRegion.className = 'boardregion';
      boardRegion.style.position = 'relative';
      // A sibling of .boardregion like .actionbar, so the overlay must query the document, not the region.
      const actionButton = document.createElement('button');
      actionButton.setAttribute('data-bs-action', 'move');
      actionButton.textContent = 'Move';
      shell.appendChild(boardRegion);
      shell.appendChild(actionButton);
      document.body.appendChild(shell);
    });

    afterEach(() => {
      shell.parentNode?.removeChild(shell);
    });

    it('resolves data-bs-action anchor outside boardregion → ring rendered', async () => {
      const gameState = makeGameState([
        { text: 'Click Move', target: { kind: 'action', actionName: 'move' } },
      ]);
      const wrapper = mount(TutorialOverlay, {
        global: {
          provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState },
          stubs: { Teleport: true },
        },
        attachTo: boardRegion,
      });
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
      expect(wrapper.text()).toContain('Click Move');

      wrapper.unmount();
    });
  });

  describe('CR-01: annotation bubble accessibility', () => {
    it('role=status bubble has no aria-hidden="true" ancestor', async () => {
      const { wrapper } = mountOverlay(
        [{ text: 'Learn this move', target: { kind: 'element', ref: { notation: 'd4' } } }],
        '<div data-bs-el-notation="d4"></div>',
      );
      await nextTick();

      const bubble = wrapper.find('[role="status"]');
      expect(bubble.exists()).toBe(true);

      let el: Element | null = bubble.element;
      while (el && el !== document.body) {
        expect(el.getAttribute('aria-hidden')).not.toBe('true');
        el = el.parentElement;
      }
    });
  });

  describe('WR-01: untargeted and explicit-placement bubble positions', () => {
    it('untargeted bubble (no target field) has an explicit position style (not empty anchorStyle)', async () => {
      const { wrapper } = mountOverlay([{ text: 'Floating tip, no target' }]);
      await nextTick();

      const bubble = wrapper.find('.bsg-board-message--annotation');
      expect(bubble.exists()).toBe(true);

      const style = (bubble.element as HTMLElement).style;
      expect(style.top).not.toBe('');
    });

    it('explicit placement="top" bubble has top position set', async () => {
      const { wrapper } = mountOverlay([
        { text: 'Top bubble', placement: 'top' },
      ]);
      await nextTick();

      const bubble = wrapper.find('.bsg-board-message--annotation');
      expect(bubble.exists()).toBe(true);
      const style = (bubble.element as HTMLElement).style;
      expect(style.top).not.toBe('');
    });

    it('explicit placement="bottom" bubble has top position set', async () => {
      const { wrapper } = mountOverlay([
        { text: 'Bottom bubble', placement: 'bottom' },
      ]);
      await nextTick();

      const bubble = wrapper.find('.bsg-board-message--annotation');
      expect(bubble.exists()).toBe(true);
      const style = (bubble.element as HTMLElement).style;
      expect(style.top).not.toBe('');
    });
    it('a targeted bubble whose target is not found honours placement="bottom" (#927)', async () => {
      const fixture = document.createElement('div');
      fixture.className = 'boardregion';
      document.body.appendChild(fixture);
      // Board at viewport (0,100), 400x400: bottom 500, so a bottom bubble sits at 500 - 80 - 8.
      vi.spyOn(fixture, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 400));
      const wrapper = mount(TutorialOverlay, {
        global: {
          provide: {
            [GAME_CONTEXT_KEYS.gameState as symbol]: makeGameState([
              { text: 'Missing target', target: { kind: 'element', ref: { notation: 'z9' } }, placement: 'bottom' },
            ]),
          },
          stubs: { Teleport: true },
        },
        attachTo: fixture,
      });
      await nextTick();

      expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(false);
      const style = (wrapper.find('.bsg-board-message--annotation').element as HTMLElement).style;
      expect(style.top).toBe('412px');
      wrapper.unmount();
    });
  });

  it('renders annotation text as plain text (no XSS via v-html)', async () => {
    const xssPayload = '<img src=x onerror=alert(1)>';
    const { wrapper } = mountOverlay([{ text: xssPayload }]);
    await nextTick();

    expect(wrapper.text()).toContain(xssPayload);
    expect(wrapper.find('img').exists()).toBe(false);
  });

  it('renders only ring for annotation with target and empty text', async () => {
    const { wrapper } = mountOverlay(
      [{ text: '', target: { kind: 'element', ref: { notation: 'd4' } } }],
      '<div data-bs-el-notation="d4"></div>',
    );
    await nextTick();

    expect(wrapper.find('.bsg-tutorial-ring').exists()).toBe(true);
  });

  // The overlay is always mounted, so a push without a tutorial must not force a board layout read (#748).
  it('does not measure the board when a push without a tutorial arrives', async () => {
    const { wrapper, fixture, gameState } = mountOverlay(undefined);
    await flushPromises();
    const measureBoard = vi.spyOn(fixture, 'getBoundingClientRect');

    gameState.value = { state: { tutorial: { stepId: 'step1' } } };
    await flushPromises();

    expect(measureBoard).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe('TutorialOverlay unmount (#749)', () => {
  it('removes the scroll listener from the region it added it to, even when that region no longer matches', async () => {
    const { wrapper, fixture } = mountOverlay(
      [{ text: 'Move here', target: { kind: 'element', ref: { notation: 'd4' } } }],
      '<div data-bs-el-notation="d4"></div>',
    );
    await nextTick();
    await nextTick();
    const removeSpy = vi.spyOn(fixture, 'removeEventListener');
    // The region stops matching `.boardregion` before unmount, so a re-query cannot find it.
    fixture.classList.remove('boardregion');
    wrapper.unmount();
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function));
    fixture.remove();
  });
});
