// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { enterIframe, leaveIframe, mountPlatformShell, type BoardComponent } from './GameShell.platform-mount.test-helper.js';
import { usePlayContext } from '../composables/useGameContext.js';
import { definePlayerPreferences } from '../player-preferences.js';
import AutoUI from './auto-ui/AutoUI.vue';

function post(data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { source: 'shufflewick', ...data } }));
}

const AskingBoard = defineComponent({
  setup() {
    const { actionController } = usePlayContext();
    return () => h('button', { 'data-testid': 'ask', onClick: () => actionController.start('move') }, 'Move');
  },
});

// Two actions, so the shell starts neither by itself; `move` asks a question.
const actions = {
  availableActions: ['move', 'pass'],
  actionMetadata: {
    move: { name: 'move', prompt: 'Move', selections: [{ name: 'to', type: 'choice', prompt: 'Where to?', choices: [{ value: 1, display: 'North' }, { value: 2, display: 'South' }] }] },
    pass: { name: 'pass', prompt: 'Pass', selections: [] },
  },
};

interface TableOptions {
  sidebarStartsCollapsed?: boolean;
  game?: string;
  init?: Record<string, unknown>;
  board?: BoardComponent;
}

async function mountAtTable({ init, board, game, ...props }: TableOptions = {}) {
  enterIframe();
  const preferences = game === undefined ? {} : { preferences: definePlayerPreferences(game, {}) };
  const wrapper = mountPlatformShell({ props: { ...props, ...preferences }, board: board ?? AskingBoard, attachTo: document.body, actionPanel: 'never chosen' });
  await nextTick();
  post({ type: 'init', seat: 0, ...init });
  post({
    type: 'game_state',
    view: {
      flowState: { currentPlayer: 0, awaitingInput: true, availableActions: actions.availableActions },
      state: { view: {}, players: [], currentPlayer: 0, isMyTurn: true, ...actions },
    },
    winners: [],
  });
  await nextTick();
  await nextTick();
  return wrapper;
}

type Mounted = Awaited<ReturnType<typeof mountAtTable>>;
const panelShown = (wrapper: Mounted) => wrapper.find('#bs-actionbar').exists();
const actionsControl = (wrapper: Mounted) => wrapper.get('.side-footer [aria-controls="bs-actionbar"]');

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
});
afterEach(leaveIframe);

describe('GameShell Action Panel, ON or OFF (#2086)', () => {
  it('starts OFF on a custom board, with or without the game\'s own preferences', async () => {
    const bare = await mountAtTable();
    expect(panelShown(bare)).toBe(false);
    bare.unmount();
    leaveIframe();

    const withPreferences = await mountAtTable({ game: 'windup' });
    expect(panelShown(withPreferences)).toBe(false);
    withPreferences.unmount();
  });

  it('keeps the player\'s ON for every game', async () => {
    const first = await mountAtTable({ game: 'windup' });
    await actionsControl(first).trigger('click');
    expect(panelShown(first)).toBe(true);
    first.unmount();
    leaveIframe();

    const other = await mountAtTable({ game: 'clockwork' });
    expect(panelShown(other)).toBe(true);
    other.unmount();
  });

  it('starts as the host says until the player has chosen', async () => {
    const seeded = await mountAtTable({ init: { actionPanel: 'open' } });
    expect(panelShown(seeded)).toBe(true);
    await seeded.get('[data-testid="bs-actionbar-close"]').trigger('click');
    seeded.unmount();
    leaveIframe();

    const chosen = await mountAtTable({ init: { actionPanel: 'open' } });
    expect(panelShown(chosen)).toBe(false);
    chosen.unmount();
  });

  it('shows the panel for a question the board started but does not answer', async () => {
    const wrapper = await mountAtTable();
    await wrapper.get('[data-testid="ask"]').trigger('click');
    await nextTick();
    await nextTick();
    expect(panelShown(wrapper)).toBe(true);
    expect(wrapper.get('#bs-actionbar').text()).toContain('North');
    wrapper.unmount();
  });

  it('always shows the panel on the automatic UI, whatever the host or the player chose, and offers no X there', async () => {
    const wrapper = await mountAtTable({ init: { actionPanel: 'closed' }, board: AutoUI });
    expect(panelShown(wrapper)).toBe(true);
    expect(wrapper.find('[data-testid="bs-actionbar-close"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('keeps the panel shown when the automatic UI is remounted', async () => {
    const generation = ref(0);
    const RemountingBoard = defineComponent({
      setup: () => () => h(AutoUI, { key: generation.value, gameView: null, playerSeat: 0 }),
    });
    const wrapper = await mountAtTable({ board: RemountingBoard });
    generation.value++;
    await nextTick();
    await nextTick();
    expect(panelShown(wrapper)).toBe(true);
    wrapper.unmount();
  });
});

describe('GameShell sidebarStartsCollapsed (#1529)', () => {
  const sidebarIsRail = (wrapper: Mounted) =>
    wrapper.get('[data-testid="bs-seats"]').classes().includes('rail');

  it('starts open when the game says nothing', async () => {
    const wrapper = await mountAtTable();
    expect(sidebarIsRail(wrapper)).toBe(false);
    wrapper.unmount();
  });

  it('starts as the rail when the game asks, and the player can still open it', async () => {
    const wrapper = await mountAtTable({ sidebarStartsCollapsed: true });
    expect(sidebarIsRail(wrapper)).toBe(true);
    const toggle = wrapper.get('[data-testid="bs-seats"] .side-edge');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    await toggle.trigger('click');
    expect(sidebarIsRail(wrapper)).toBe(false);
    wrapper.unmount();
  });
});
