// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { h, nextTick } from 'vue';
import PlayShell from './PlayShell.vue';

class PanelResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', PanelResizeObserver);
  localStorage.clear();
});

// Torn down between tests: focus tests live in the real document, where a leftover shell answers activeElement.
const mounted: VueWrapper[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  vi.unstubAllGlobals();
});

function mountDock(options: { attach?: boolean } = {}): VueWrapper {
  const wrapper = mount(PlayShell, {
    props: {
      players: [{ seat: 0, name: 'Ivy' }, { seat: 1, name: 'Rook' }],
      playerSeat: 0,
      mayAct: true,
      panelToken: { name: 'Ivy', seat: 0 },
    },
    slots: {
      board: () => h('div', { class: 'my-board' }, 'board'),
      controls: () => h('button', { class: 'my-controls' }, 'More'),
      'action-panel': () => h('button', { class: 'own-action' }, 'Jump'),
    },
    ...(options.attach ? { attachTo: document.body } : {}),
  });
  mounted.push(wrapper);
  return wrapper;
}

const actionsControl = (wrapper: VueWrapper) => wrapper.get('.sidebar [aria-controls="bs-actionbar"]');
const closeButton = (wrapper: VueWrapper) => wrapper.find('[data-testid="bs-actionbar-close"]');
const shown = (wrapper: VueWrapper) => wrapper.find('#bs-actionbar').exists();
const saved = () => localStorage.getItem('boardsmith-preference:boardsmith:actionPanel');

describe('the Action Panel is ON or OFF, and OFF to start', () => {
  it('starts OFF: the bar is not in the page and the board takes no bottom chrome', () => {
    const wrapper = mountDock();
    expect(shown(wrapper)).toBe(false);
    expect(wrapper.classes()).toContain('action-panel-off');
    expect(actionsControl(wrapper).attributes('aria-expanded')).toBe('false');
  });

  it('opens from Actions and stays ON across turns until closed with X', async () => {
    const wrapper = mountDock();
    await actionsControl(wrapper).trigger('click');
    expect(shown(wrapper)).toBe(true);
    expect(wrapper.classes()).not.toContain('action-panel-off');
    expect(actionsControl(wrapper).attributes('aria-expanded')).toBe('true');
    expect(wrapper.get('#bs-actionbar').text()).toContain('Jump');

    await wrapper.setProps({ mayAct: false });
    await wrapper.setProps({ mayAct: true });
    expect(shown(wrapper), 'a new turn put the panel away').toBe(true);

    await closeButton(wrapper).trigger('click');
    expect(shown(wrapper)).toBe(false);
  });

  it('turns OFF from Actions as well', async () => {
    const wrapper = mountDock();
    await actionsControl(wrapper).trigger('click');
    await actionsControl(wrapper).trigger('click');
    expect(shown(wrapper)).toBe(false);
  });

  it('saves the choice for every game, so the next shell starts as the player left it', async () => {
    const first = mountDock();
    await actionsControl(first).trigger('click');
    expect(saved()).toBe('"open"');
    first.unmount();
    mounted.length = 0;

    expect(shown(mountDock())).toBe(true);
  });

  it('marks Actions when the game waits on this seat while the panel is OFF, and not once it is ON', async () => {
    const wrapper = mountDock();
    expect(actionsControl(wrapper).attributes('aria-label')).toBe('Actions, your move');
    await wrapper.setProps({ mayAct: false });
    expect(actionsControl(wrapper).attributes('aria-label')).toBe('Actions');
    await wrapper.setProps({ mayAct: true });
    await actionsControl(wrapper).trigger('click');
    expect(actionsControl(wrapper).attributes('aria-label')).toBe('Actions');
  });
});

describe('the shell holds the Action Panel open while the board cannot offer every move', () => {
  it('shows the panel with no way to close it, and leaves the saved choice alone', async () => {
    const wrapper = mountDock();
    await wrapper.setProps({ actionPanelForced: true });
    expect(shown(wrapper)).toBe(true);
    expect(closeButton(wrapper).exists()).toBe(false);
    expect(actionsControl(wrapper).attributes('aria-disabled')).toBe('true');
    expect(actionsControl(wrapper).attributes('aria-expanded')).toBe('true');
    await actionsControl(wrapper).trigger('click');
    expect(shown(wrapper)).toBe(true);
    expect(saved()).toBeNull();
  });

  it("goes back to the player's choice once the board can offer every move again", async () => {
    const wrapper = mountDock();
    await wrapper.setProps({ actionPanelForced: true });
    await wrapper.setProps({ actionPanelForced: false });
    expect(shown(wrapper)).toBe(false);
    await actionsControl(wrapper).trigger('click');
    await wrapper.setProps({ actionPanelForced: true });
    await wrapper.setProps({ actionPanelForced: false });
    expect(shown(wrapper)).toBe(true);
  });
});

describe("the host's seed for the Action Panel", () => {
  it('opens the panel when the player has never chosen', async () => {
    const wrapper = mountDock();
    await wrapper.setProps({ actionPanelSeed: 'open' });
    expect(shown(wrapper)).toBe(true);
    expect(saved()).toBeNull();
  });

  it("gives way to the player's own choice", async () => {
    localStorage.setItem('boardsmith-preference:boardsmith:actionPanel', JSON.stringify('closed'));
    const wrapper = mountDock();
    await wrapper.setProps({ actionPanelSeed: 'open' });
    expect(shown(wrapper)).toBe(false);
  });
});

describe('a seat the game is not waiting on', () => {
  it("still gets the adapter's panel, with no turn token", async () => {
    const wrapper = mountDock();
    await actionsControl(wrapper).trigger('click');
    await wrapper.setProps({ mayAct: false });
    expect(wrapper.get('#bs-actionbar').text()).toContain('Jump');
    expect(wrapper.find('.turn-token').exists()).toBe(false);
  });
});

describe('the keyboard keeps its place', () => {
  it('lands focus on Actions when the panel closes under a focused control', async () => {
    const wrapper = mountDock({ attach: true });
    await actionsControl(wrapper).trigger('click');
    (wrapper.get('.own-action').element as HTMLElement).focus();

    await closeButton(wrapper).trigger('click');
    await nextTick();
    expect(shown(wrapper)).toBe(false);
    expect(document.activeElement).toBe(actionsControl(wrapper).element);
  });

  it('moves focus from the X to Actions when the panel comes to be held open, so it never falls to the page', async () => {
    const wrapper = mountDock({ attach: true });
    await actionsControl(wrapper).trigger('click');
    (closeButton(wrapper).element as HTMLElement).focus();
    await wrapper.setProps({ actionPanelForced: true });
    await nextTick();
    expect(document.activeElement).toBe(actionsControl(wrapper).element);
  });

  it("moves focus from the X to the phone's menu button when the panel comes to be held open", async () => {
    const wrapper = mountDock({ attach: true });
    await actionsControl(wrapper).trigger('click');
    await wrapper.setProps({ isCompact: true });
    (closeButton(wrapper).element as HTMLElement).focus();
    await wrapper.setProps({ actionPanelForced: true });
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-testid="bs-menu-toggle"]').element);
  });

  it("leaves the phone's menu open when its Actions is pressed while the panel is held open", async () => {
    const wrapper = mountDock({ attach: true });
    await wrapper.setProps({ isCompact: true, actionPanelForced: true, mobileExpanded: true });
    const actions = wrapper.findAll('.mobile-strip button').find((button) => button.attributes('aria-label')?.startsWith('Actions') && !button.element.closest('[inert]'))!;
    await actions.trigger('click');
    expect(wrapper.emitted('update:mobileExpanded')).toBeUndefined();
  });
});
