// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import ControlsMenu from './ControlsMenu.vue';

// jsdom lacks matchMedia
vi.stubGlobal('matchMedia', vi.fn(() => ({
  matches: false,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
})));

// jsdom lacks ResizeObserver
vi.stubGlobal('ResizeObserver', vi.fn(() => ({
  observe: vi.fn(),
  unobserve: vi.fn(),
  disconnect: vi.fn(),
})));

function mountMenu(props: Record<string, unknown> = {}) {
  return mount(ControlsMenu, {
    props: {
      play: { autoEndTurn: false, zoom: 1, canUndo: false },
      ...props,
    },
    attachTo: document.body,
  });
}

describe('ControlsMenu — the bot demo item', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  function findDemoItem(): Element | undefined {
    return Array.from(document.body.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.includes('Watch bot demo'));
  }

  function findActionHelpToggle(): Element | undefined {
    const buttons = document.body.querySelectorAll('[role="menuitemcheckbox"]');
    return Array.from(buttons).find(b => b.textContent?.includes('Show action help'));
  }

  it('offers the demo at a table with bots', async () => {
    const wrapper = mountMenu({ showDemo: true });
    await wrapper.find('button.menubtn').trigger('click');

    expect(findDemoItem()).toBeDefined();
    wrapper.unmount();
  });

  it('offers no demo at a table without bots', async () => {
    const wrapper = mountMenu();
    await wrapper.find('button.menubtn').trigger('click');

    expect(findDemoItem()).toBeUndefined();
    wrapper.unmount();
  });

  it('hides the demo when teaching is locked, and keeps action help', async () => {
    const wrapper = mountMenu({ showDemo: true, teachingDisabled: true, hasActionHelp: true });
    await wrapper.find('button.menubtn').trigger('click');

    expect(findDemoItem()).toBeUndefined();
    expect(findActionHelpToggle()).toBeDefined();
    wrapper.unmount();
  });

  it('asks for the demo when chosen', async () => {
    const wrapper = mountMenu({ showDemo: true });
    await wrapper.find('button.menubtn').trigger('click');

    (findDemoItem() as HTMLElement).click();
    expect(wrapper.emitted('demo-toggle')).toHaveLength(1);
    wrapper.unmount();
  });
});
