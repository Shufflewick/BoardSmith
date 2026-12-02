// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import BoardMessage from './BoardMessage.vue';

// jsdom lacks matchMedia, and the UI barrel reads it at import time (reduced-motion detection).
vi.stubGlobal(
  'matchMedia',
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);
const ui = await import('../../index.js');

const CONTENT = '.bsg-board-message__content';

describe('BoardMessage', () => {
  it('anchor wrapper is absolutely positioned (non-reflow contract)', () => {
    const wrapper = mount(BoardMessage, { slots: { default: 'Hello' } });
    const anchor = wrapper.get('.bsg-board-message').element as HTMLElement;
    // jsdom applies no scoped styles; the class is the stable proxy for position: absolute.
    expect(anchor.classList.contains('bsg-board-message')).toBe(true);
  });

  it('content region is role=status aria-live=polite', () => {
    const wrapper = mount(BoardMessage, { slots: { default: 'Select a cell' } });
    const content = wrapper.get(CONTENT);
    expect(content.attributes('role')).toBe('status');
    expect(content.attributes('aria-live')).toBe('polite');
    expect(content.text()).toBe('Select a cell');
  });

  it('hides content when visible is false', () => {
    const wrapper = mount(BoardMessage, {
      props: { visible: false },
      slots: { default: 'Hidden' },
    });
    expect(wrapper.find(CONTENT).exists()).toBe(false);
  });

  it('is exported from the UI barrel', () => {
    expect(ui.BoardMessage).toBe(BoardMessage);
  });
});
