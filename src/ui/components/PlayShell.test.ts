// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineComponent, h, nextTick, Teleport } from 'vue';
import PlayShell from './PlayShell.vue';
import ControlsMenu from './ControlsMenu.vue';
import Toast from './Toast.vue';
import DisabledReasonTooltip from './helpers/DisabledReasonTooltip.vue';
import { GAME_CONTEXT_KEYS } from '../composables/useGameContext.js';
import { useActionController } from '../composables/useActionController.js';
import { useFocusTrap } from '../composables/useFocusTrap.js';
import { anchorAttrs, BOARD_INTERACTION_KEY, createBoardInteraction } from '../composables/useBoardInteraction.js';
import { ref, computed } from 'vue';

class PanelResizeObserver {
  static instances: PanelResizeObserver[] = [];
  callback: (entries: Array<Partial<ResizeObserverEntry>>) => void;
  observed = new Set<Element>();
  disconnect = vi.fn();
  constructor(callback: (entries: Array<Partial<ResizeObserverEntry>>) => void) { this.callback = callback; PanelResizeObserver.instances.push(this); }
  observe(el: Element) { this.observed.add(el); }
}
beforeEach(() => { PanelResizeObserver.instances = []; vi.stubGlobal('ResizeObserver', PanelResizeObserver); localStorage.clear(); });
afterEach(() => vi.unstubAllGlobals());

function controller() {
  return useActionController({
    sendAction: async () => ({ success: true }),
    availableActions: ref(['look']),
    actionMetadata: ref({ look: { name: 'look', prompt: 'Look around', selections: [] } }),
    isMyTurn: ref(true),
  });
}

function mountShell(props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}, options: { attachTo?: Element } = {}) {
  const ctl = controller();
  return mount(PlayShell, {
    props: {
      boardFailed: false,
      players: [{ seat: 0, name: 'Ivy' }, { seat: 1, name: 'Rook' }],
      playerSeat: 0,
      messages: [],
      mayAct: true,
      availableActions: ['look'],
      actionMetadata: { look: { name: 'look', prompt: 'Look around', selections: [] } },
      actionPanelSeed: 'open',
      ...props,
    },
    slots: { board: () => h('div', { class: 'my-board' }, 'board'), ...slots },
    global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: ctl } },
    ...options,
  });
}

describe('the action-panel slot (#1160)', () => {
  it('tells a game panel used directly through PlayShell whether the board failed', async () => {
    const panel = (props: { boardFailed: boolean }) => h('p', { class: 'own-panel' }, `boardFailed=${props.boardFailed}`);
    const wrapper = mountShell({ boardFailed: true }, { 'action-panel': panel });
    expect(wrapper.find('.own-panel').text()).toBe('boardFailed=true');
    await wrapper.setProps({ boardFailed: false });
    expect(wrapper.find('.own-panel').text()).toBe('boardFailed=false');
  });
});

describe('a shell that fills the action panel itself (#1928)', () => {
  const bare = { boardFailed: false, players: [{ seat: 1, name: 'Seat 1' }], playerSeat: 1, messages: [], mayAct: true, actionPanelSeed: 'open' as const };

  it('mounts with no action controller and no enumerated actions, and shows its own panel', () => {
    const wrapper = mount(PlayShell, {
      props: bare,
      slots: { board: () => h('div', 'board'), 'action-panel': () => h('p', { class: 'own-panel' }, 'Up') },
    });
    expect(wrapper.find('.own-panel').text()).toBe('Up');
  });

  it('refuses the enumerated panel without an action controller, naming what to do', () => {
    expect(() => mount(PlayShell, { props: bare, slots: { board: () => h('div', 'board') } }))
      .toThrow(/the enumerated action panel needs the action controller.*or fill the #action-panel slot/);
  });
});

describe('the layout', () => {
  it('draws the sidebar, the board region and the action bar', () => {
    const wrapper = mountShell();
    expect(wrapper.find('[data-testid="bs-seats"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="bs-board"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="bs-actionbar"]').exists()).toBe(true);
  });

  it('puts the game\'s board in the board slot, inside the zoom container', () => {
    const wrapper = mountShell();
    expect(wrapper.find('.game-shell__zoom-container .my-board').exists()).toBe(true);
  });

  it('draws the board error message unzoomed, and the board at its zoom again once it draws (#1158)', async () => {
    const wrapper = mountShell({ zoomLevel: 1.27, boardFailed: true });
    const zoom = () => (wrapper.get('.game-shell__zoom-container').element as HTMLElement).style.getPropertyValue('--zoom-level');
    expect(zoom()).toBe('1');
    await wrapper.setProps({ boardFailed: false });
    expect(zoom()).toBe('1.27');
  });

  it('magnifies the board by a transform, in a frame the size of the magnified board, so the region scrolls to all of it (#1608)', async () => {
    const wrapper = mountShell({ zoomLevel: 2 });
    await nextTick();
    const container = wrapper.get('.game-shell__zoom-container').element as HTMLElement;
    const frame = wrapper.get('.game-shell__zoom-frame').element as HTMLElement;
    expect(container.parentElement).toBe(frame);
    const observer = PanelResizeObserver.instances.find((o) => o.observed.has(container))!;
    // A cqw-sized board is rarely a whole pixel, so the size is fractional.
    observer.callback([{ contentRect: { width: 300.25, height: 200.5 } as DOMRectReadOnly }]);
    await nextTick();
    expect([frame.style.width, frame.style.height]).toEqual(['600.5px', '401px']);
    await wrapper.setProps({ zoomLevel: 1 });
    expect([frame.style.width, frame.style.height], 'at 100% the frame is the board\'s own size').toEqual(['', '']);
  });

  it('keeps the modal host outside the board scroller and zoom container', () => {
    const wrapper = mountShell();
    const modal = wrapper.get('#bs-game-modal').element;
    const board = wrapper.get('[data-testid="bs-board"]').element;
    expect(board.contains(modal)).toBe(false);
    expect(modal.parentElement).toBe(board.parentElement);
  });

  it('keeps the game modal host and game-over scrim above the action panel as it grows without resizing the board', async () => {
    const wrapper = mountShell();
    await nextTick();
    const bar = wrapper.get('[data-testid="bs-actionbar"]').element;
    const observer = PanelResizeObserver.instances.find(o => o.observed.has(bar));
    expect(observer).toBeDefined();
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({height:260} as DOMRect);
    observer!.callback([]); await nextTick();
    const viewport = wrapper.get('.board-viewport');
    expect(viewport.attributes('style')).toContain('--bsg-bar-clearance: 260px');
    expect(wrapper.get('[data-testid="bs-board"]').attributes('style')).toBeUndefined();
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({height:80} as DOMRect);
    observer!.callback([]); await nextTick();
    expect(viewport.attributes('style')).toContain('--bsg-bar-clearance: 80px');
    wrapper.unmount(); expect(observer!.disconnect).toHaveBeenCalled();
  });

  it('sizes the board\'s scroll room to what the bar covers, shrinking it only as the player scrolls out of it (#1755)', async () => {
    const wrapper = mountShell();
    await nextTick();
    const viewport = wrapper.get('.board-viewport');
    const region = wrapper.get('[data-testid="bs-board"]').element as HTMLElement;
    const computed = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === region ? ({ paddingBottom: '50px' } as CSSStyleDeclaration) : computed(el, pseudo));
    let room = () => 0;
    Object.defineProperty(region, 'clientHeight', { configurable: true, get: () => 600 });
    Object.defineProperty(region, 'scrollHeight', { configurable: true, get: () => 740 + room() + 50 });
    const roomShown = () => String(Math.max(0, Number(viewport.attributes('style')!.match(/--bsg-board-tail: ([\d.]+)px/)![1]) - 50));
    room = () => Number(roomShown());
    const barAt = async (height: number) => {
      const bar = wrapper.get('[data-testid="bs-actionbar"]').element;
      vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ height } as DOMRect);
      [...PanelResizeObserver.instances].reverse().find(o => o.observed.has(bar))!.callback([]); await nextTick();
    };
    const scrollTo = async (top: number) => {
      region.scrollTop = top;
      region.dispatchEvent(new Event('scroll')); await nextTick();
    };

    await barAt(260);
    expect(roomShown(), 'the room is what the bar covers past the reserved row').toBe('210');
    await barAt(80);
    expect(roomShown(), 'room the player has not scrolled into stayed after the bar shrank').toBe('30');
    await barAt(260);
    await scrollTo(400);
    await barAt(80);
    expect(roomShown(), 'the room shrank under a board scrolled into it, which clamps the scroll and moves the board').toBe('210');
    await scrollTo(250);
    expect(roomShown(), 'the room the player scrolled out of stayed').toBe('60');
    await scrollTo(0);
    expect(roomShown()).toBe('30');
    const closeBar = async () => { await wrapper.get('[data-testid="bs-actionbar-close"]').trigger('click'); await nextTick(); };
    await closeBar();
    expect(roomShown(), 'the bar put down kept room under the board').toBe('0');
    await wrapper.get('.sidebar [aria-controls="bs-actionbar"]').trigger('click'); await nextTick();
    await barAt(260);
    await scrollTo(400);
    await closeBar();
    expect(roomShown(), 'the bar going down dropped the room under a scrolled board, which moves the board').toBe('210');
    await scrollTo(0);
    expect(roomShown()).toBe('0');
  });

  it('always hosts the modal target a game teleports into', () => {
    expect(mountShell().find('#bs-game-modal').exists()).toBe(true);
  });
});

describe('seat identity and presence', () => {
  it('names the seats it was given', () => {
    expect(mountShell().text()).toContain('Ivy');
  });

  it('marks who is here when the backend has presence', () => {
    const wrapper = mountShell({ presentSeats: [0] });
    const marks = wrapper.findAll('.conn-status');
    expect(marks[0]!.classes()).toContain('is-online');
    expect(marks[1]!.classes()).toContain('is-offline');
  });

  it('marks nobody when it has none', () => {
    expect(mountShell().findAll('.conn-status')).toHaveLength(0);
  });

  it('hands #player-strip-extra to both seat strips, the phone bar and the rail (#1513)', () => {
    const extra = ({ player }: { player: { seat: number } }) => h('span', { class: 'hp' }, `HP ${player.seat}`);
    const wrapper = mountShell({ sidebarRail: true }, { 'player-strip-extra': extra });

    expect(wrapper.findAll('.mobile-strip .hp').map((el) => el.text())).toEqual(['HP 0', 'HP 1']);
    expect(wrapper.findAll('.side-scroll .seat-strip .hp').map((el) => el.text())).toEqual(['HP 0', 'HP 1']);
  });

  it('opens the full players and log on a phone even when the sidebar is the rail (#1529)', () => {
    const wrapper = mountShell({ sidebarRail: true, isCompact: true, mobileExpanded: true });

    expect(wrapper.find('.side-scroll .seat-strip').exists()).toBe(false);
    expect(wrapper.find('[data-testid="bs-log"]').exists()).toBe(true);
  });

  it('closes the phone overlay when the screen widens past compact, so it cannot stay stuck open (#1610)', async () => {
    const wrapper = mountShell({ isCompact: true, mobileExpanded: true });
    await wrapper.setProps({ isCompact: false });
    expect(wrapper.emitted('update:mobileExpanded')).toEqual([[false]]);
  });

  describe('the open phone overlay takes what its scrim covers out of reach (#2036)', () => {
    const touchControls = { 'touch-controls': () => h('button', 'Jump'), 'board-notice': () => h('p', 'Reconnecting') };
    const inert = (wrapper: ReturnType<typeof mountShell>) => ({
      board: wrapper.find('[data-testid="bs-board"]').attributes('inert') !== undefined,
      notice: wrapper.find('.board-notice').attributes('inert') !== undefined,
      overlays: wrapper.find('.board-overlays').attributes('inert') !== undefined,
      modals: wrapper.find('#bs-game-modal').attributes('inert') !== undefined,
      touchControls: wrapper.find('.touch-controls').attributes('inert') !== undefined,
      actionBar: wrapper.find('.actionbar-frame').attributes('inert') !== undefined,
      strip: wrapper.find('[data-testid="bs-seats"]').attributes('inert') !== undefined,
    });

    it('makes the board, its pop-ups and the action bar inert while the overlay is open, and the overlay stays reachable', async () => {
      const wrapper = mountShell({ isCompact: true }, touchControls);
      expect(Object.values(inert(wrapper))).not.toContain(true);
      await wrapper.setProps({ mobileExpanded: true });
      expect(inert(wrapper)).toEqual({ board: true, notice: true, overlays: true, modals: true, touchControls: true, actionBar: true, strip: false });
      await wrapper.setProps({ mobileExpanded: false });
      expect(Object.values(inert(wrapper))).not.toContain(true);
    });

    it('keeps the controls a running game leaves above the scrim reachable', () => {
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true, drawerLeavesControls: true }, touchControls);
      expect(inert(wrapper)).toEqual({ board: true, notice: true, overlays: true, modals: false, touchControls: false, actionBar: false, strip: false });
    });

    it('covers the board as usual when the player opens the menu over chrome the board hides, since the menu button stays (#2084)', () => {
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true, chromeHidden: true }, touchControls);
      expect(inert(wrapper)).toEqual({ board: true, notice: true, overlays: true, modals: true, touchControls: true, actionBar: true, strip: false });
    });

    it('keeps the board inert behind an open game dialog when the overlay closes, and frees it when the dialog closes too', async () => {
      let trap!: ReturnType<typeof useFocusTrap>;
      const Dialog = defineComponent({
        setup() {
          const el = ref<HTMLElement | null>(null);
          trap = useFocusTrap(el);
          return () => h('div', { ref: el, role: 'dialog' }, [h('button', 'Discard')]);
        },
      });
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true, drawerLeavesControls: true }, { 'touch-controls': () => h(Dialog) }, { attachTo: document.body });
      trap.open();
      const board = () => wrapper.find('[data-testid="bs-board"]').attributes('inert');
      await wrapper.setProps({ mobileExpanded: false });
      expect(board()).toBe('');
      trap.close();
      expect(board()).toBeUndefined();
      wrapper.unmount();
    });

    it('moves focus from the board to the overlay\'s toggle as the overlay opens, so it is not dropped', async () => {
      const wrapper = mountShell({ isCompact: true }, { board: () => h('button', { class: 'piece' }, 'Fire') }, { attachTo: document.body });
      (wrapper.find('.piece').element as HTMLElement).focus();
      await wrapper.setProps({ mobileExpanded: true });
      expect(document.activeElement).toBe(wrapper.find('.mobile-strip__toggle').element);
      wrapper.unmount();
    });
  });

  it('leaves both seat strips as they were when the game does not fill #player-strip-extra (#1513)', () => {
    const seats = mountShell({ sidebarRail: true }).findAll('.seat-strip .pt');

    expect(seats).toHaveLength(4);
    for (const seat of seats) expect((seat.element as HTMLElement).style.gridTemplateRows).toBe('');
  });
});

describe('the log', () => {
  it('renders the lines it was given', () => {
    const wrapper = mountShell({ messages: [{ text: 'The fire gutters.' }] });
    expect(wrapper.find('[data-testid="bs-log"]').text()).toContain('The fire gutters.');
  });

  it('says what silence means in the caller\'s own words', () => {
    const wrapper = mountShell({ logEmptyText: 'Nothing has been said since you arrived' });
    expect(wrapper.text()).toContain('Nothing has been said since you arrived');
  });
});

describe('the action panel', () => {
  it('is up when the viewer may act', () => {
    expect(mountShell().find('[data-testid="bs-action-panel"]').exists()).toBe(true);
  });

  it('is down when they may not', () => {
    expect(mountShell({ mayAct: false }).find('[data-testid="bs-action-panel"]').exists()).toBe(false);
  });

  it('is up with its Undo when they may not act but may undo, as after handing the turn off (#1788)', () => {
    const panel = mountShell({ mayAct: false, canUndo: true }).find('[data-testid="bs-action-panel"]');
    expect(panel.find('.undo-btn').exists()).toBe(true);
  });

  it('offers the actions it was handed', () => {
    expect(mountShell().find('[data-testid="bs-action-panel"]').text()).toMatch(/look/i);
  });
});

describe('what is the adapter\'s and not the shell\'s', () => {
  it('renders the adapter\'s own connection indicator, whatever axis it is on', () => {
    const wrapper = mountShell({ connection: { tone: 'stale', title: 'Connection lost' } });
    const dot = wrapper.find('[data-testid="bs-connection"]');
    expect(dot.attributes('title')).toBe('Connection lost');
    expect(dot.classes()).toContain('stale');
  });

  it('shows no indicator when the adapter has nothing to say', () => {
    expect(mountShell().find('[data-testid="bs-connection"]').exists()).toBe(false);
  });

  it.each([
    ['slow', null, 'Your connection is slow.'],
    ['lost', { tone: 'connected', title: 'Connected.' }, 'Your connection was lost. Reconnecting...'],
  ] as const)('shows the host\'s %s connection over the adapter\'s own, on the board and the phone strip (#2085)', (connection, own, title) => {
    const wrapper = mountShell({ connection: own, hostChrome: { items: [], connection } });
    const dot = wrapper.get('[data-testid="bs-connection"]');
    expect([dot.attributes('title'), dot.classes()]).toEqual([title, expect.arrayContaining([connection])]);
    expect(wrapper.get('.mobile-strip__conn').classes()).toContain(connection);
  });

  it('leaves the adapter\'s indicator alone while the host says its connection is good (#2085)', () => {
    const wrapper = mountShell({ connection: { tone: 'stale', title: 'Connection lost' }, hostChrome: { items: [], connection: 'good' } });
    expect(wrapper.get('[data-testid="bs-connection"]').attributes('title')).toBe('Connection lost');
  });

  it('hosts the adapter\'s debug surface in one place, with the tab set the adapter owns', () => {
    const wrapper = mountShell({}, { debug: () => h('div', { class: 'table-debug' }) });
    expect(wrapper.find('[data-testid="bs-debug"] .table-debug').exists()).toBe(true);
  });

  it('has no debug region at all when the adapter offers none', () => {
    expect(mountShell().find('[data-testid="bs-debug"]').exists()).toBe(false);
  });

  it('hosts the adapter\'s own board overlays over the board, outside its scroller', () => {
    const wrapper = mountShell({}, { 'board-overlays': () => h('div', { class: 'game-over' }) });
    const overlay = wrapper.get('.game-over').element;
    const board = wrapper.get('[data-testid="bs-board"]').element;
    expect(board.contains(overlay)).toBe(false);
    expect(overlay.parentElement!.parentElement).toBe(board.parentElement);
  });

  it('lays the board overlays in one layer over the board, so their content never takes the board\'s space', () => {
    const wrapper = mountShell({}, { 'board-overlays': () => h('p', { class: 'banner' }) });
    const layer = wrapper.get('.banner').element.parentElement!;
    expect(layer.classList.contains('board-overlays')).toBe(true);
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'PlayShell.vue'), 'utf-8');
    const rule = css.match(/\n\.board-overlays \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/position:\s*absolute;/);
    expect(rule).toMatch(/inset:\s*0;/);
    expect(rule).toMatch(/pointer-events:\s*none;/);
    expect(css).toMatch(/\n:where\(\.board-overlays\) > :deep\(\*\) \{\s*pointer-events:\s*auto;/);
  });
});

describe('the page\'s singletons belong to the root shell, not to PlayShell (#308)', () => {
  it('mounts no toast of its own', () => {
    expect(mountShell().findComponent(Toast).exists()).toBe(false);
  });

  it('mounts no disabled-reason tooltip of its own', () => {
    expect(mountShell().findComponent(DisabledReasonTooltip).exists()).toBe(false);
  });
});

describe('what the board draws (#1589)', () => {
  it('reports an element the game draws on the board or in the game modal host, and none drawn elsewhere', async () => {
    const interaction = createBoardInteraction();
    const ctl = controller();
    const wrapper = mount(PlayShell, {
      attachTo: document.body,
      props: {
        boardFailed: false,
        players: [{ seat: 0, name: 'Ivy' }, { seat: 1, name: 'Rook' }],
        playerSeat: 0,
        messages: [],
        mayAct: true,
        availableActions: ['look'],
        actionMetadata: { look: { name: 'look', prompt: 'Look around', selections: [] } },
      },
      slots: {
        board: () => h('div', [
          h('div', anchorAttrs({ id: 11 })),
          h(Teleport, { to: '#bs-game-modal', defer: true }, [h('div', anchorAttrs({ id: 12 }))]),
        ]),
        'sidebar-extra': () => h('div', anchorAttrs({ id: 13 })),
      },
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: ctl, [BOARD_INTERACTION_KEY as symbol]: interaction } },
    });
    await flushPromises();
    expect(interaction.isDrawn({ id: 11 }), 'on the board').toBe(true);
    expect(interaction.isDrawn({ id: 12 }), 'in the game modal host').toBe(true);
    expect(interaction.isDrawn({ id: 13 }), 'in the sidebar').toBe(false);
    wrapper.unmount();
  });
});

describe('the log, which only a backend without one leaves out (#1933)', () => {
  it('shows a table\'s empty log, and names the log in the drawer and the phone toggle', () => {
    const wrapper = mountShell({ messages: [] });
    expect(wrapper.find('.sidebar-history').exists()).toBe(true);
    expect(wrapper.get('[data-testid="bs-seats"]').attributes('aria-label')).toBe('Players and log');
    expect(wrapper.get('.mobile-strip__toggle').attributes('aria-label')).toBe('Open menu, players and log');
  });

  it('draws no log for a backend that has none, and names only the players', () => {
    const wrapper = mountShell({ messages: null });
    expect(wrapper.find('.sidebar-history').exists()).toBe(false);
    expect(wrapper.get('[data-testid="bs-seats"]').attributes('aria-label')).toBe('Players');
    expect(wrapper.get('.mobile-strip__toggle').attributes('aria-label')).toBe('Open menu, players');
  });
});

describe('the menu bar and the sidebar footer (#2084)', () => {
  const controls = { controls: () => h('button', { class: 'menubtn', 'aria-label': 'Game controls' }) };
  const host = { items: ['home', 'help', 'chat', 'leave', 'report_bug'] } as const;
  const names = (wrapper: ReturnType<typeof mountShell>, within: string) =>
    wrapper.findAll(`${within} :is(button, a)`).filter((el) => !el.element.closest('[inert]')).map((el) => el.attributes('aria-label'));
  const press = (wrapper: ReturnType<typeof mountShell>, within: string, name: string) =>
    wrapper.findAll(`${within} [aria-label="${name}"]`).find((el) => !el.element.closest('[inert]'))!.trigger('click');

  describe('on a phone', () => {
    it('holds only Actions, Game controls and the close button outside a host', () => {
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true }, controls);
      expect(names(wrapper, '.mobile-strip')).toEqual(['Actions', 'Game controls', 'Close menu']);
    });

    it('adds the host\'s items, and sends the one chosen to the host and closes the menu', async () => {
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true, hostChrome: host }, controls);
      expect(names(wrapper, '.mobile-strip')).toEqual(['Back to Shufflewick', 'Actions', 'Rules and tutorials', 'Table chat', 'Report a bug', 'Leave table', 'Game controls', 'Close menu']);
      await press(wrapper, '.mobile-strip', 'Leave table');
      expect(wrapper.emitted('host-action')).toEqual([['leave']]);
      expect(wrapper.emitted('update:mobileExpanded')).toEqual([[false]]);
    });

    it('opens Help at the host\'s helpUrl in a new tab instead of asking the host', async () => {
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true, hostChrome: { items: ['help'], helpUrl: 'https://example.com/rules' } });
      const help = wrapper.findAll('.mobile-strip a[aria-label="Rules and tutorials"]').find((el) => !el.element.closest('[inert]'))!;
      expect([help.attributes('href'), help.attributes('target')]).toEqual(['https://example.com/rules', '_blank']);
      await help.trigger('click');
      expect(wrapper.emitted('host-action')).toBeUndefined();
    });

    it('counts unread chat with the log on the closed menu button, and names it', () => {
      const wrapper = mountShell({ isCompact: true, unreadLogCount: 2, hostChrome: { items: ['chat'], unread: { chat: 3 } } });
      const toggle = wrapper.get('.mobile-strip__toggle');
      expect(toggle.attributes('aria-label')).toBe('Open menu, players and log, 5 new');
      expect(toggle.get('[data-bs-unread]').text()).toBe('5');
    });

    it('says it is the player\'s move on the menu button and on Actions while the Action Panel is OFF', async () => {
      const wrapper = mountShell({ isCompact: true, actionPanelSeed: 'closed' });
      expect(wrapper.get('.mobile-strip__toggle').attributes('aria-label')).toBe('Open menu, players and log, your move');
      await wrapper.setProps({ mobileExpanded: true });
      expect(names(wrapper, '.mobile-strip')).toContain('Actions, your move');
    });

    it('turns the Action Panel ON from Actions and closes the menu', async () => {
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true, actionPanelSeed: 'closed' });
      await press(wrapper, '.mobile-strip', 'Actions, your move');
      expect(wrapper.find('#bs-actionbar').exists()).toBe(true);
      expect(wrapper.emitted('update:mobileExpanded')).toEqual([[false]]);
    });

    it('closes on Escape and gives focus back to the menu button', async () => {
      const wrapper = mountShell({ isCompact: true, mobileExpanded: true }, controls, { attachTo: document.body });
      const actions = wrapper.findAll('.mobile-strip [aria-label="Actions"]').find((el) => !el.element.closest('[inert]'))!;
      (actions.element as HTMLElement).focus();
      await actions.trigger('keydown', { key: 'Escape' });
      expect(wrapper.emitted('update:mobileExpanded')).toEqual([[false]]);
      await wrapper.setProps({ mobileExpanded: false });
      await nextTick();
      expect(document.activeElement).toBe(wrapper.get('.mobile-strip__toggle').element);
      wrapper.unmount();
    });
  });

  describe('from 640px up', () => {
    it('puts Actions, Game controls and the host\'s items in the sidebar footer, and the controls no longer in the action bar', () => {
      const wrapper = mountShell({ hostChrome: host }, controls);
      expect(names(wrapper, '.side-footer')).toEqual(['Actions', 'Game controls', 'Back to Shufflewick', 'Rules and tutorials', 'Table chat', 'Report a bug', 'Leave table']);
      expect(wrapper.find('[data-testid="bs-actionbar"] .menubtn').exists()).toBe(false);
    });

    it('holds no host items outside a host', () => {
      const wrapper = mountShell({}, controls);
      expect(names(wrapper, '.side-footer')).toEqual(['Actions', 'Game controls']);
    });

    it('on the rail, keeps the host\'s items behind one button that opens them, with their unread count', async () => {
      const wrapper = mountShell({ sidebarRail: true, hostChrome: { items: ['home', 'chat', 'leave'], unread: { chat: 2 } } }, controls, { attachTo: document.body });
      expect(names(wrapper, '.side-footer')).toEqual(['Actions', 'Game controls', 'Shufflewick menu, 2 unread']);
      await wrapper.get('[aria-label="Shufflewick menu, 2 unread"]').trigger('click');
      await nextTick();
      expect(names(wrapper, '[role="dialog"]')).toEqual(['Back to Shufflewick', 'Table chat, 2 unread', 'Leave table']);
      await wrapper.get('[role="dialog"] [aria-label="Table chat, 2 unread"]').trigger('click');
      expect(wrapper.emitted('host-action')).toEqual([['chat']]);
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      wrapper.unmount();
    });
  });

  it('takes the host\'s notice out of reach under the open phone menu\'s scrim (#2036)', async () => {
    const wrapper = mountShell({ isCompact: true, hostChrome: { items: ['reload_update'] } });
    const notice = () => wrapper.get('[data-testid="bs-host-notice"]').attributes('inert');
    expect(notice()).toBeUndefined();
    await wrapper.setProps({ mobileExpanded: true });
    expect(notice()).toBe('');
  });

  it('closes the phone menu once the game\'s controls menu, opened from it, closes', async () => {
    const wrapper = mount(PlayShell, {
      props: { boardFailed: false, players: [{ seat: 0, name: 'Ivy' }], playerSeat: 0, messages: [], mayAct: true, isCompact: true, mobileExpanded: true },
      slots: { board: () => h('div', 'board'), 'action-panel': () => h('p', 'panel'), controls: () => h(ControlsMenu) },
      attachTo: document.body,
    });
    const gear = wrapper.findAll('.menubtn').find((el) => !el.element.closest('[inert]'))!;
    await gear.trigger('click');
    expect(wrapper.emitted('update:mobileExpanded')).toBeUndefined();
    await gear.trigger('click');
    expect(wrapper.emitted('update:mobileExpanded')).toEqual([[false]]);
    wrapper.unmount();
  });

  it('keeps the phone menu open when Escape closes only the game\'s controls menu', async () => {
    const wrapper = mount(PlayShell, {
      props: { boardFailed: false, players: [{ seat: 0, name: 'Ivy' }], playerSeat: 0, messages: [], mayAct: true, isCompact: true, mobileExpanded: true },
      slots: { board: () => h('div', 'board'), 'action-panel': () => h('p', 'panel'), controls: () => h(ControlsMenu) },
      attachTo: document.body,
    });
    const gear = wrapper.findAll('.menubtn').find((el) => !el.element.closest('[inert]'))!;
    await gear.trigger('click');
    await nextTick();
    document.querySelector<HTMLElement>('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(wrapper.emitted('update:mobileExpanded')).toBeUndefined();
    wrapper.unmount();
  });

  it('shows the host\'s notice over the board, and an update waiting with a Reload that asks the host', async () => {
    const wrapper = mountShell({ hostChrome: { items: ['reload_update'], notice: 'Bots are taking their turns' } });
    const notice = wrapper.get('[role="status"][data-testid="bs-host-notice"]');
    expect(notice.text()).toContain('Bots are taking their turns');
    await notice.get('button').trigger('click');
    expect(wrapper.emitted('host-action')).toEqual([['reload_update']]);
  });
});
