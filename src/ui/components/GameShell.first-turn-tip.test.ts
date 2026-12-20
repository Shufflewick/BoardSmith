// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import gameShellSource from './GameShell.vue?raw';
import { defineComponent, h, nextTick } from 'vue';
import { flushPromises } from '@vue/test-utils';
import {
  enterIframe,
  leaveIframe,
  mountPlatformShell,
  postFromHost,
  type BoardComponent,
} from './GameShell.platform-mount.test-helper.js';
import { useBoardInteraction, anchorAttrs, candidateAttrs } from '../composables/useBoardInteraction.js';
import { definePlayerPreferences } from '../player-preferences.js';

const TWO_ACTIONS = {
  availableActions: ['move', 'pass'],
  actionMetadata: {
    move: { name: 'move', prompt: 'Move piece', selections: [] },
    pass: { name: 'pass', prompt: 'Pass turn', selections: [] },
  },
};

function elementPickActions(count: number) {
  const validElements = Array.from({ length: count }, (_, i) => ({
    id: 100 + i,
    display: `Tile ${i + 1}`,
    refs: [{ role: 'highlight' as const, ref: { id: 100 + i } }],
  }));
  return {
    availableActions: ['place'],
    actionMetadata: {
      place: {
        name: 'place',
        prompt: 'Place stone',
        selections: [
          {
            name: 'tile',
            type: 'element' as const,
            prompt: 'Choose a tile',
            validElements,
          },
        ],
      },
    },
  };
}

function boardWithTiles(count: number): BoardComponent {
  return defineComponent({
    name: 'TileBoard',
    setup() {
      const board = useBoardInteraction();
      const ids = Array.from({ length: count }, (_, i) => 100 + i);
      return () =>
        h(
          'div',
          { class: 'tile-board' },
          ids.map((id) =>
            h(
              'button',
              {
                type: 'button',
                ...anchorAttrs({ id }, 'tile'),
                ...candidateAttrs(board.candidateLabel({ id })),
                onClick: () => board.triggerElementSelect({ id }),
              },
              `Tile ${id}`,
            ),
          ),
        );
    },
  });
}

function sendState(
  stateOverrides: Record<string, unknown> = {},
  flowOverrides: Record<string, unknown> = {},
) {
  const actions = (stateOverrides.availableActions as string[] | undefined) ?? TWO_ACTIONS.availableActions;
  postFromHost({
    type: 'game_state',
    view: {
      flowState: { currentPlayer: 1, awaitingInput: true, availableActions: actions, ...flowOverrides },
      state: {
        view: { className: 'DemoGame' },
        players: [{ name: 'Alice', seat: 1 }, { name: 'Bob', seat: 2 }],
        currentPlayer: 1,
        isMyTurn: true,
        actionsThisTurn: 0,
        gameInstanceId: 'run-1',
        restoreEpoch: 0,
        othersUndoEpoch: 0,
        viewerSeat: 1,
        ...TWO_ACTIONS,
        ...stateOverrides,
      },
    },
    winners: [],
  });
}

async function flushUi() {
  await flushPromises();
  await nextTick();
  await nextTick();
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
});

afterEach(() => {
  leaveIframe();
});

describe('GameShell firstTurnTip banner and Turn 1 legal-move pulse (#2024)', () => {
  it('renders no banner and no pulse when no firstTurnTip is declared', async () => {
    enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({ type: 'init', seat: 1, gameId: 'plain-game' });
    sendState();
    await flushUi();

    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-bs-first-turn-pulse]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('shows a dismissible Turn 1 banner from host init and pulses the first legal action', async () => {
    enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'demo-game',
      firstTurnTip: 'Move one piece toward the center to score points.',
    });
    sendState();
    await flushUi();

    const banner = wrapper.find('[data-testid="bs-first-turn-tip"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('Move one piece toward the center to score points.');
    expect(wrapper.find('[data-testid="bs-first-turn-tip-help"]').exists()).toBe(false);

    const moveBtn = wrapper.get('[data-bs-action="move"]');
    const passBtn = wrapper.get('[data-bs-action="pass"]');
    expect(moveBtn.attributes('data-bs-first-turn-pulse')).toBe('true');
    expect(passBtn.attributes('data-bs-first-turn-pulse')).toBeUndefined();
    wrapper.unmount();
  });

  it('auto-dismisses both banner and pulse after completing the first move and remembers dismissal per game', async () => {
    const posted = enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'go-fish',
      firstTurnTip: 'Ask another player for a rank you hold to build books of four.',
    });
    sendState();
    await flushUi();

    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(true);
    expect(wrapper.get('[data-bs-action="move"]').attributes('data-bs-first-turn-pulse')).toBe('true');

    await wrapper.get('[data-bs-action="move"]').trigger('click');
    await nextTick();
    const req = posted.find(
      (m): m is { type: string; requestId: string; op: string } =>
        typeof m === 'object' && m !== null && (m as { type?: string }).type === 'server_request' && (m as { op?: string }).op === 'action',
    );
    expect(req).toBeDefined();

    postFromHost({
      type: 'server_response',
      requestId: req!.requestId,
      result: { success: true },
    });
    await flushUi();

    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-bs-first-turn-pulse]')).toHaveLength(0);
    wrapper.unmount();
    leaveIframe();

    // Returning to the same game does not nag again.
    enterIframe();
    const returning = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'go-fish',
      firstTurnTip: 'Ask another player for a rank you hold to build books of four.',
    });
    sendState({ gameInstanceId: 'run-2' });
    await flushUi();
    expect(returning.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    expect(returning.findAll('[data-bs-first-turn-pulse]')).toHaveLength(0);
    returning.unmount();
    leaveIframe();

    // A different game still shows its own Turn 1 tip.
    enterIframe();
    const otherGame = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'checkers',
      firstTurnTip: 'Move a piece diagonally forward.',
    });
    sendState({ gameInstanceId: 'run-3', view: { className: 'CheckersGame' } });
    await flushUi();
    expect(otherGame.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(true);
    otherGame.unmount();
  });

  it('keeps the banner and pulse visible if the first action attempt fails', async () => {
    const posted = enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'retry-game',
      firstTurnTip: 'Pick a legal move.',
    });
    sendState();
    await flushUi();

    await wrapper.get('[data-bs-action="move"]').trigger('click');
    await nextTick();
    const req = posted.find(
      (m): m is { type: string; requestId: string; op: string } =>
        typeof m === 'object' && m !== null && (m as { type?: string }).type === 'server_request' && (m as { op?: string }).op === 'action',
    );
    postFromHost({
      type: 'server_response',
      requestId: req!.requestId,
      result: { success: false, error: 'Blocked' },
    });
    await flushUi();

    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(true);
    expect(wrapper.get('[data-bs-action="move"]').attributes('data-bs-first-turn-pulse')).toBe('true');
    wrapper.unmount();
  });

  it('dismisses manually via the close button and remembers dismissal per game', async () => {
    enterIframe();
    const wrapper = mountPlatformShell({
      props: {
        firstTurnTip: 'Collect three gems to win.',
        preferences: definePlayerPreferences('gems', {}),
      },
      attachTo: document.body,
    });
    await nextTick();
    postFromHost({ type: 'init', seat: 1 });
    sendState();
    await flushUi();

    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(true);
    await wrapper.get('[data-testid="bs-first-turn-tip-dismiss"]').trigger('click');
    await flushUi();

    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-bs-first-turn-pulse]')).toHaveLength(0);
    wrapper.unmount();
    leaveIframe();

    enterIframe();
    const second = mountPlatformShell({
      props: {
        firstTurnTip: 'Collect three gems to win.',
        preferences: definePlayerPreferences('gems', {}),
      },
      attachTo: document.body,
    });
    await nextTick();
    postFromHost({ type: 'init', seat: 1 });
    sendState({ gameInstanceId: 'run-2' });
    await flushUi();
    expect(second.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    second.unmount();
  });

  it('pulses legal selectable board elements (all when <= 6, only the first when > 6)', async () => {
    enterIframe();
    const smallBoard = mountPlatformShell({
      board: boardWithTiles(3),
      attachTo: document.body,
    });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'small-board',
      firstTurnTip: 'Tap any highlighted tile.',
    });
    sendState(elementPickActions(3));
    await flushUi();

    const pulsedSmall = smallBoard.findAll('.tile-board [data-bs-first-turn-pulse="true"]');
    expect(pulsedSmall.map((el) => el.attributes('data-bs-el-id'))).toEqual(['100', '101', '102']);
    smallBoard.unmount();
    leaveIframe();

    enterIframe();
    const largeBoard = mountPlatformShell({
      board: boardWithTiles(10),
      attachTo: document.body,
    });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'large-board',
      firstTurnTip: 'Tap any open hex.',
    });
    sendState(elementPickActions(10));
    await flushUi();

    const pulsedLarge = largeBoard.findAll('.tile-board [data-bs-first-turn-pulse="true"]');
    expect(pulsedLarge.map((el) => el.attributes('data-bs-el-id'))).toEqual(['100']);
    largeBoard.unmount();
  });

  it('renders an inline "Rules and tutorials" link for safe helpUrl and invokes onHelp or posts help_requested', async () => {
    const onHelp = vi.fn();
    enterIframe();
    const withProp = mountPlatformShell({
      props: {
        firstTurnTip: 'Play a card from your hand.',
        helpUrl: 'https://shufflewick.pub/games/go-fish/rules',
        onHelp,
      },
      attachTo: document.body,
    });
    await nextTick();
    postFromHost({ type: 'init', seat: 1, gameId: 'help-prop' });
    sendState();
    await flushUi();

    const link = withProp.get('[data-testid="bs-first-turn-tip-help"]');
    expect(link.text()).toContain('Rules and tutorials');
    expect(link.attributes('href')).toBe('https://shufflewick.pub/games/go-fish/rules');
    await link.trigger('click');
    expect(onHelp).toHaveBeenCalledTimes(1);
    withProp.unmount();
    leaveIframe();

    // Host postMessage helpAction posts help_requested back to the parent frame, and unsafe URLs are ignored.
    const posted = enterIframe();
    const withHost = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'help-host',
      firstTurnTip: 'Play a card from your hand.',
      helpUrl: 'javascript:alert(1)',
      helpAction: true,
    });
    sendState();
    await flushUi();

    const hostBtn = withHost.get('[data-testid="bs-first-turn-tip-help"]');
    expect(hostBtn.element.tagName).toBe('BUTTON');
    expect(hostBtn.attributes('href')).toBeUndefined();
    await hostBtn.trigger('click');
    expect(posted).toContainEqual({ source: 'shufflewick-game', type: 'help_requested' });
    withHost.unmount();
  });

  it('hides the banner when it is not the player turn, during a tutorial, or when actionsThisTurn > 0', async () => {
    enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'gating-game',
      firstTurnTip: 'Take your first turn.',
    });

    sendState({ isMyTurn: false, currentPlayer: 2 }, { currentPlayer: 2 });
    await flushUi();
    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);

    sendState({ isMyTurn: true, tutorial: { stepId: 'intro', content: [{ text: 'Welcome' }] } });
    await flushUi();
    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);

    sendState({ isMyTurn: true, actionsThisTurn: 1 });
    await flushUi();
    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('accepts relative helpUrl paths and rejects protocol-relative URLs', async () => {
    enterIframe();
    const withRelative = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'relative-help',
      firstTurnTip: 'Take a card.',
      helpUrl: '/games/go-fish/rules',
    });
    sendState();
    await flushUi();

    const relLink = withRelative.get('[data-testid="bs-first-turn-tip-help"]');
    expect(relLink.element.tagName).toBe('A');
    expect(relLink.attributes('href')).toBe('/games/go-fish/rules');

    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'relative-help',
      firstTurnTip: 'Take a card.',
      helpUrl: '//evil.example/phish',
    });
    await flushUi();
    expect(withRelative.find('[data-testid="bs-first-turn-tip-help"]').exists()).toBe(false);

    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'relative-help',
      firstTurnTip: 'Take a card.',
      helpUrl: '/\\evil.example/phish',
    });
    await flushUi();
    expect(withRelative.find('[data-testid="bs-first-turn-tip-help"]').exists()).toBe(false);
    withRelative.unmount();
  });

  it('does not consume the first-turn tip when moves are completed during a tutorial (#2024 review F4)', async () => {
    const posted = enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'tutorial-then-real',
      firstTurnTip: 'Take your first real turn.',
    });
    sendState({
      tutorial: { stepId: 'intro', content: [{ text: 'Welcome to tutorial' }] },
      actionsThisTurn: 0,
    });
    await flushUi();
    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);

    // Complete a move during the tutorial.
    await wrapper.get('[data-bs-action="move"]').trigger('click');
    await nextTick();
    const req = posted.find(
      (m): m is { type: string; requestId: string; op: string } =>
        typeof m === 'object' && m !== null && (m as { type?: string }).type === 'server_request' && (m as { op?: string }).op === 'action',
    );
    postFromHost({
      type: 'server_response',
      requestId: req!.requestId,
      result: { success: true },
    });
    sendState({
      tutorial: { stepId: 'step-2', content: [{ text: 'Next step' }] },
      actionsThisTurn: 1,
    });
    await flushUi();
    wrapper.unmount();
    leaveIframe();

    // Now start a real game of the same game: the tip must STILL appear!
    enterIframe();
    const realGame = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'tutorial-then-real',
      firstTurnTip: 'Take your first real turn.',
    });
    sendState({ gameInstanceId: 'real-run-1', actionsThisTurn: 0 });
    await flushUi();
    expect(realGame.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(true);
    realGame.unmount();
  });

  it('still dismisses on the player first real move if a bridge auto-execute returns early without resolving (#2024 review F3)', async () => {
    const posted = enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'early-refusal-game',
      firstTurnTip: 'Choose your first move.',
    });
    // Simultaneous step already completed -> executeAction refuses locally without calling resolveAction.
    sendState(
      {
        availableActions: ['draw'],
        actionMetadata: { draw: { name: 'draw', prompt: 'Draw', selections: [] } },
        actionsThisTurn: 0,
      },
      { awaitingPlayers: [{ playerIndex: 1, completed: true, availableActions: ['draw'] }] },
    );
    await flushUi();

    // Real Turn 1 opens with player moves.
    sendState(
      { ...TWO_ACTIONS, actionsThisTurn: 0 },
      { awaitingPlayers: undefined },
    );
    await flushUi();
    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(true);

    posted.length = 0;
    await wrapper.get('[data-bs-action="move"]').trigger('click');
    await nextTick();
    const moveReq = posted.find(
      (m): m is { type: string; requestId: string; op: string } =>
        typeof m === 'object' && m !== null && (m as { type?: string }).type === 'server_request' && (m as { op?: string }).op === 'action',
    );
    postFromHost({
      type: 'server_response',
      requestId: moveReq!.requestId,
      result: { success: true },
    });
    await flushUi();
    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('gives SVG pulse rules higher specificity than the generic box-shadow pulse rule (#2024 review F2)', () => {
    expect(gameShellSource).toContain('svg [data-bs-first-turn-pulse]:not(:focus-visible)');
  });

  it('does not auto-dismiss when a lone no-pick Turn 1 action is auto-executed before the player acts', async () => {
    const posted = enterIframe();
    const wrapper = mountPlatformShell({ attachTo: document.body });
    await nextTick();
    postFromHost({
      type: 'init',
      seat: 1,
      gameId: 'auto-draw-game',
      firstTurnTip: 'Play a card from your hand to score points.',
    });
    // Turn 1 starts with a lone no-pick draw action that useBoardActionBridge auto-executes.
    sendState({
      availableActions: ['draw'],
      actionMetadata: {
        draw: { name: 'draw', prompt: 'Draw', selections: [] },
      },
      actionsThisTurn: 0,
    });
    await flushUi();

    const drawReq = posted.find(
      (m): m is { type: string; requestId: string; op: string; payload?: { actionName?: string } } =>
        typeof m === 'object'
        && m !== null
        && (m as { type?: string }).type === 'server_request'
        && (m as { op?: string }).op === 'action',
    );
    expect(drawReq?.payload?.actionName).toBe('draw');

    // Broadcast lands before server_response with actionsThisTurn: 1 and the player's real Turn 1 actions.
    sendState({
      ...TWO_ACTIONS,
      actionsThisTurn: 1,
    });
    postFromHost({
      type: 'server_response',
      requestId: drawReq!.requestId,
      result: { success: true },
    });
    await flushUi();

    // Banner and pulse must STILL be visible until the player makes a real move.
    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(true);
    expect(wrapper.get('[data-bs-action="move"]').attributes('data-bs-first-turn-pulse')).toBe('true');

    // Now the player clicks Move -> banner and pulse auto-dismiss.
    posted.length = 0;
    await wrapper.get('[data-bs-action="move"]').trigger('click');
    await nextTick();
    const moveReq = posted.find(
      (m): m is { type: string; requestId: string; op: string } =>
        typeof m === 'object' && m !== null && (m as { type?: string }).type === 'server_request' && (m as { op?: string }).op === 'action',
    );
    postFromHost({
      type: 'server_response',
      requestId: moveReq!.requestId,
      result: { success: true },
    });
    await flushUi();

    expect(wrapper.find('[data-testid="bs-first-turn-tip"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-bs-first-turn-pulse]')).toHaveLength(0);
    wrapper.unmount();
  });
});
