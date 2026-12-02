// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import ControlsMenu from './ControlsMenu.vue';
import { Game, Player, Action, actionStep, type GameOptions } from '../../engine/index.js';
import { executeOp } from '../../session/stateless-ops.js';
import { succeeded } from '../../session/op-result.test-helper.js';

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
      hasTutorial: true,
      ...props,
    },
    attachTo: document.body,
  });
}

function findTutorialButton(): HTMLElement | undefined {
  const buttons = document.body.querySelectorAll<HTMLElement>('[role="menuitem"]');
  return Array.from(buttons).find(b => {
    const text = b.textContent?.trim() ?? '';
    return text === 'Start tutorial' || text === 'Exit tutorial';
  });
}

describe('ControlsMenu — Tutorial group toggle (R-02)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('A: shows "Start tutorial" and emits start-tutorial when isTutorialRunning is false', async () => {
    const wrapper = mountMenu({ isTutorialRunning: false });
    await wrapper.find('button.menubtn').trigger('click');

    const btn = findTutorialButton();
    expect(btn, 'Expected tutorial button to be present').toBeDefined();
    expect(btn!.textContent?.trim()).toBe('Start tutorial');

    btn!.click();
    await wrapper.vm.$nextTick();

    const emitted = wrapper.emitted('teaching-action') as string[][];
    expect(emitted).toBeDefined();
    expect(emitted.some(args => args[0] === 'start-tutorial')).toBe(true);
    wrapper.unmount();
  });

  it('B: shows "Exit tutorial" and emits exit-tutorial when isTutorialRunning is true', async () => {
    const wrapper = mountMenu({ isTutorialRunning: true });
    await wrapper.find('button.menubtn').trigger('click');

    const btn = findTutorialButton();
    expect(btn, 'Expected tutorial button to be present').toBeDefined();
    expect(btn!.textContent?.trim()).toBe('Exit tutorial');

    btn!.click();
    await wrapper.vm.$nextTick();

    const emitted = wrapper.emitted('teaching-action') as string[][];
    expect(emitted).toBeDefined();
    expect(emitted.some(args => args[0] === 'exit-tutorial')).toBe(true);
    wrapper.unmount();
  });

  it('A-default: shows "Start tutorial" when isTutorialRunning is omitted', async () => {
    const wrapper = mountMenu();
    await wrapper.find('button.menubtn').trigger('click');

    const btn = findTutorialButton();
    expect(btn, 'Expected tutorial button to be present').toBeDefined();
    expect(btn!.textContent?.trim()).toBe('Start tutorial');
    wrapper.unmount();
  });

  it('tutorial group is hidden when hasTutorial is false/absent', async () => {
    const wrapper = mountMenu({ hasTutorial: false });
    await wrapper.find('button.menubtn').trigger('click');

    const btn = findTutorialButton();
    expect(btn).toBeUndefined();
    wrapper.unmount();
  });
});

class OneSeatTurnGame extends Game<OneSeatTurnGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({ root: actionStep({ actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! }) });
  }
}

async function broadcastHasTutorial(seat: number): Promise<boolean> {
  const started = succeeded(await executeOp(
    {
      gameClass: OneSeatTurnGame,
      gameType: 'one-seat-turn',
      minPlayers: 2,
      maxPlayers: 2,
      tutorial: {
        learnerSeat: 1,
        steps: [{ id: 'intro', gate: { action: 'pass' }, content: [{ text: 'Take a pass action.' }] }],
      },
    },
    { playerCount: 2, seed: 'learner-seat-menu' },
    null,
    null,
    { type: 'start' },
  ));
  const views = started.playerViews as Array<{ state: { hasTutorial?: boolean } }>;
  return views[seat - 1].state.hasTutorial ?? false;
}

describe('ControlsMenu: Start tutorial is offered only to the learner seat (#678)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('seat 1 sees "Start tutorial" on a seat-1 tutorial', async () => {
    const wrapper = mountMenu({ hasTutorial: await broadcastHasTutorial(1) });
    await wrapper.find('button.menubtn').trigger('click');

    expect(findTutorialButton()?.textContent?.trim()).toBe('Start tutorial');
    wrapper.unmount();
  });

  it('seat 2 does not see "Start tutorial" on a seat-1 tutorial', async () => {
    const wrapper = mountMenu({ hasTutorial: await broadcastHasTutorial(2) });
    await wrapper.find('button.menubtn').trigger('click');

    expect(findTutorialButton()).toBeUndefined();
    wrapper.unmount();
  });
});

describe('ControlsMenu — teachingDisabled lockout (Phase 111 LOCK-01)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  function findTeachingItems(): HTMLElement[] {
    const all = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'));
    const teachingLabels = ['Get a hint', 'Watch bot demo', 'Stop demo', 'Show move quality', 'Start tutorial', 'Exit tutorial'];
    return all.filter(el => {
      const text = el.textContent?.trim() ?? '';
      return teachingLabels.some(label => text.includes(label));
    });
  }

  function findActionHelpToggle(): Element | undefined {
    const buttons = document.body.querySelectorAll('[role="menuitemcheckbox"]');
    return Array.from(buttons).find(b => b.textContent?.includes('Show action help'));
  }

  it('LOCK-01-A: hides ALL four teaching affordances when teachingDisabled=true, even with showHint=true and hasTutorial=true', async () => {
    const wrapper = mountMenu({
      showHint: true,
      hasTutorial: true,
      teachingDisabled: true,
    });
    await wrapper.find('button.menubtn').trigger('click');

    const items = findTeachingItems();
    expect(items, 'No Teaching/Tutorial items should render when teachingDisabled=true').toHaveLength(0);
    wrapper.unmount();
  });

  it('LOCK-01-B: action help toggle (Show action help) still renders when teachingDisabled=true and hasActionHelp=true', async () => {
    const wrapper = mountMenu({
      showHint: true,
      hasTutorial: true,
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
      hasTutorial: true,
      teachingDisabled: false,
    });
    await wrapper.find('button.menubtn').trigger('click');

    const items = findTeachingItems();
    expect(items.length, 'Teaching items should render when teachingDisabled=false').toBeGreaterThanOrEqual(4);
    wrapper.unmount();
  });

  it('LOCK-01-D: existing render is unchanged when teachingDisabled is absent (default behavior)', async () => {
    const wrapper = mountMenu({
      showHint: true,
      hasTutorial: true,
    });
    await wrapper.find('button.menubtn').trigger('click');

    const items = findTeachingItems();
    expect(items.length, 'Teaching items should render when teachingDisabled is omitted').toBeGreaterThanOrEqual(4);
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
