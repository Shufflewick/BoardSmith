// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, nextTick, ref } from 'vue';
import PlayShell from './PlayShell.vue';
import ControlsMenu from './ControlsMenu.vue';
import { useHideChrome } from '../composables/hideChrome.js';
import { useMenuCommands } from '../composables/menuCommands.js';
import { useToast } from '../composables/useToast.js';
import { turnActionPanelOn } from '../composables/actionPanel.test-helper.js';

const mounted: VueWrapper[] = [];
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  localStorage.clear();
});
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  vi.unstubAllGlobals();
});

const ran = vi.fn();
async function shell(props: Record<string, unknown> = {}) {
  const hidden = ref(true);
  const Board = defineComponent(() => {
    useHideChrome(() => hidden.value);
    useMenuCommands(() => [{ label: 'Watch the last battle', run: ran }]);
    const toast = useToast();
    return () => h('button', { class: 'piece', onClick: () => toast.show('Saved.', { duration: 0 }) }, 'Piece');
  });
  const wrapper = mount(PlayShell, {
    props: { players: [{ seat: 1, name: 'Ivy' }], playerSeat: 1, mayAct: true, ...props },
    slots: {
      board: () => h(Board),
      controls: () => h(ControlsMenu),
      'action-panel': () => h('button', { class: 'own-action' }, 'Jump'),
      'board-notice': ({ panelShown }: { panelShown: boolean }) => h('i', { class: 'told' }, String(panelShown)),
    },
    attachTo: document.body,
  });
  mounted.push(wrapper);
  await nextTick();
  return { wrapper, hidden };
}

const overHidden = (wrapper: VueWrapper) => wrapper.find('.actions-over-hidden');
const panel = (wrapper: VueWrapper) => wrapper.find('#bs-actionbar');
const closeButton = (wrapper: VueWrapper) => wrapper.find('[data-testid="bs-actionbar-close"]');

describe('Actions while the board hides the chrome (#2227)', () => {
  it('stays over the board, says it is the player\'s move, and opens and closes the panel without changing the choice they keep', async () => {
    const { wrapper } = await shell();
    expect(wrapper.classes()).toContain('chrome-hidden');
    expect(overHidden(wrapper).attributes('aria-label')).toBe('Actions, your move');
    expect(panel(wrapper).exists()).toBe(false);
    await overHidden(wrapper).trigger('click');
    expect(panel(wrapper).text()).toContain('Jump');
    expect(wrapper.get('.told').text()).toBe('true');
    await closeButton(wrapper).trigger('click');
    expect(panel(wrapper).exists()).toBe(false);
    expect(localStorage.getItem('boardsmith-preference:boardsmith:actionPanel')).toBeNull();
  });

  it('keeps a panel the player leaves open, or a move the board does not make holds open, hidden until they press it, and lets them close it again', async () => {
    turnActionPanelOn();
    const { wrapper, hidden } = await shell({ actionPanelForced: true });
    expect(panel(wrapper).exists()).toBe(false);
    await overHidden(wrapper).trigger('click');
    expect(closeButton(wrapper).exists()).toBe(true);
    await overHidden(wrapper).trigger('click');
    expect(panel(wrapper).exists()).toBe(false);
    hidden.value = false;
    await nextTick();
    expect(overHidden(wrapper).exists()).toBe(false);
    expect(panel(wrapper).exists()).toBe(true);
    hidden.value = true;
    await nextTick();
    expect(panel(wrapper).exists()).toBe(false);
  });

  it('opens from the phone\'s menu, which stays over the hidden chrome, with no second button', async () => {
    const { wrapper } = await shell({ isCompact: true, mobileExpanded: true });
    expect(overHidden(wrapper).exists()).toBe(false);
    await wrapper.get('.sidebar [aria-controls="bs-actionbar"]:not([inert] *)').trigger('click');
    expect(panel(wrapper).exists()).toBe(true);
  });

  it('keeps the keyboard where the player can go on: on the board as the chrome hides, on Actions as the panel or the button goes', async () => {
    turnActionPanelOn();
    const { wrapper, hidden } = await shell();
    hidden.value = false;
    await nextTick();
    wrapper.get<HTMLElement>('.own-action').element.focus();
    hidden.value = true;
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-testid="bs-board"]').element);

    await overHidden(wrapper).trigger('click');
    (closeButton(wrapper).element as HTMLElement).focus();
    await closeButton(wrapper).trigger('click');
    await nextTick();
    expect(document.activeElement).toBe(overHidden(wrapper).element);

    hidden.value = false;
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('.sidebar [aria-controls="bs-actionbar"]').element);
  });
});

describe('what every board can use, whichever engine draws it in the shell (#2227)', () => {
  it('lists the board\'s commands in the game controls menu', async () => {
    const { wrapper } = await shell();
    await wrapper.get('.menubtn').trigger('click');
    [...document.body.querySelectorAll<HTMLElement>('[role="menu"] button')].find((item) => item.textContent?.trim() === 'Watch the last battle')!.click();
    expect(ran).toHaveBeenCalledOnce();
  });

  it('shows the board\'s toasts', async () => {
    const { wrapper } = await shell();
    await wrapper.get('.piece').trigger('click');
    expect(document.body.querySelector('.toast[role="status"]')!.textContent).toContain('Saved.');
    document.body.querySelector<HTMLElement>('.toast-dismiss')!.click();
  });
});
