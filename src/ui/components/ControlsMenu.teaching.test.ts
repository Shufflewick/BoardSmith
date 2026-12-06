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

describe('ControlsMenu — teachingDisabled lockout (Phase 111 LOCK-01)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  function findTeachingItems(): HTMLElement[] {
    const all = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'));
    const teachingLabels = ['Get a hint', 'Watch bot demo', 'Stop demo', 'Show move quality'];
    return all.filter(el => {
      const text = el.textContent?.trim() ?? '';
      return teachingLabels.some(label => text.includes(label));
    });
  }

  function findActionHelpToggle(): Element | undefined {
    const buttons = document.body.querySelectorAll('[role="menuitemcheckbox"]');
    return Array.from(buttons).find(b => b.textContent?.includes('Show action help'));
  }

  it('LOCK-01-A: hides every teaching affordance when teachingDisabled=true, even with showHint=true', async () => {
    const wrapper = mountMenu({
      showHint: true,
      teachingDisabled: true,
    });
    await wrapper.find('button.menubtn').trigger('click');

    const items = findTeachingItems();
    expect(items, 'No Teaching items should render when teachingDisabled=true').toHaveLength(0);
    wrapper.unmount();
  });

  it('LOCK-01-B: action help toggle (Show action help) still renders when teachingDisabled=true and hasActionHelp=true', async () => {
    const wrapper = mountMenu({
      showHint: true,
      teachingDisabled: true,
      hasActionHelp: true,
    });
    await wrapper.find('button.menubtn').trigger('click');

    const toggle = findActionHelpToggle();
    expect(toggle, 'Show action help toggle must be visible when teachingDisabled=true (D-06)').toBeDefined();
    wrapper.unmount();
  });

  it('LOCK-01-C: existing render is unchanged when teachingDisabled=false (default behavior)', async () => {
    const wrapper = mountMenu({
      showHint: true,
      teachingDisabled: false,
    });
    await wrapper.find('button.menubtn').trigger('click');

    const items = findTeachingItems();
    expect(items.length, 'Teaching items should render when teachingDisabled=false').toBe(3);
    wrapper.unmount();
  });

  it('LOCK-01-D: existing render is unchanged when teachingDisabled is absent (default behavior)', async () => {
    const wrapper = mountMenu({
      showHint: true,
    });
    await wrapper.find('button.menubtn').trigger('click');

    const items = findTeachingItems();
    expect(items.length, 'Teaching items should render when teachingDisabled is omitted').toBe(3);
    wrapper.unmount();
  });
});

describe('ControlsMenu — heatmap toggle gating (heatmapSupported)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  function findHeatmapToggle(): Element | undefined {
    const buttons = document.body.querySelectorAll('[role="menuitemcheckbox"]');
    return Array.from(buttons).find(b => b.textContent?.includes('Show move quality'));
  }

  function findTeachingItem(label: string): Element | undefined {
    const all = document.body.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]');
    return Array.from(all).find(el => el.textContent?.includes(label));
  }

  it('shows the heatmap toggle when heatmapSupported=true (spatial board)', async () => {
    const wrapper = mountMenu({ showHint: true, heatmapSupported: true });
    await wrapper.find('button.menubtn').trigger('click');

    expect(findHeatmapToggle(), 'Show move quality must render for grid/hex games').toBeDefined();
    wrapper.unmount();
  });

  it('shows the heatmap toggle when heatmapSupported is omitted (defaults to true)', async () => {
    const wrapper = mountMenu({ showHint: true });
    await wrapper.find('button.menubtn').trigger('click');

    expect(findHeatmapToggle(), 'Show move quality must default to visible').toBeDefined();
    wrapper.unmount();
  });

  it('hides ONLY the heatmap toggle when heatmapSupported=false (gridless game)', async () => {
    const wrapper = mountMenu({ showHint: true, heatmapSupported: false });
    await wrapper.find('button.menubtn').trigger('click');

    expect(findHeatmapToggle(), 'Show move quality must hide for gridless games').toBeUndefined();
    expect(findTeachingItem('Get a hint'), 'Get a hint stays available for gridless games').toBeDefined();
    expect(findTeachingItem('Watch bot demo'), 'Watch bot demo stays available for gridless games').toBeDefined();
    wrapper.unmount();
  });
});
