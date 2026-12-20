import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, type Component, type FunctionalComponent } from 'vue';
import GameShell from './GameShell.vue';
import DebugPanel from './DebugPanel.vue';
import { defineGameUIs, defaultUI, type GameUIRegistry } from '../game-uis.js';
import type { PlayerPreferences } from '../player-preferences.js';
import type { PlayerColorMark } from './PlayersPanel.vue';
import { turnActionPanelOn } from '../composables/actionPanel.test-helper.js';

// The shell detects a host at setup by `window.parent !== window`, so set it before mounting.
import { vi } from 'vitest';

// The shell observes panel size for its modal viewport; jsdom has no layout observer.
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

// jsdom ships no matchMedia; GameShell's compact-tier watch needs one.
if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

export type BoardComponent = Exclude<Component, FunctionalComponent>;

const StubBoard = defineComponent({ name: 'StubBoard', setup: () => () => h('div', 'board') });

const realParent = Object.getOwnPropertyDescriptor(window, 'parent');

export function enterIframe(): unknown[] {
  const posted: unknown[] = [];
  Object.defineProperty(window, 'parent', {
    configurable: true,
    value: { postMessage: (message: unknown) => posted.push(message) },
  });
  return posted;
}

// Call in afterEach, or the next file inherits an iframe.
export function leaveIframe(): void {
  if (realParent) Object.defineProperty(window, 'parent', realParent);
}

interface PlatformShellOptions {
  board?: BoardComponent;
  uis?: GameUIRegistry;
  props?: {
    platformActionPanelEscapeHatch?: boolean;
    providesOwnGameOverUi?: boolean;
    'provides-own-game-over-ui'?: boolean;
    formatTurnDeadline?: (remainingMs: number) => string;
    sidebarStartsCollapsed?: boolean;
    preferences?: PlayerPreferences;
    playerColorMarks?: readonly PlayerColorMark[];
    firstTurnTip?: string;
    helpUrl?: string;
    onHelp?: () => void;
  };
  slots?: Record<string, (slotProps: Record<string, unknown>) => unknown>;
  attachTo?: HTMLElement;
  /** Most tests read the Action Panel, so the player has turned it ON unless a test says they never chose. */
  actionPanel?: 'on' | 'never chosen';
}

export function mountPlatformShell(options: PlatformShellOptions = {}) {
  if (options.actionPanel !== 'never chosen') turnActionPanelOn();
  return mount(GameShell, {
    props: {
      uis: options.uis ?? defineGameUIs({ Stub: defaultUI(options.board ?? StubBoard) }),
      ...options.props,
    },
    slots: options.slots,
    attachTo: options.attachTo,
  });
}

export const DEBUG_TABLE_PLAYERS = [{ name: 'P1', seat: 1 }, { name: 'P2', seat: 2 }];

export function postFromHost(data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { source: 'shufflewick', ...data } }));
}

export async function mountTableWithDebugPanel(
  board: BoardComponent,
  seatState: Record<string, unknown> = {},
  slots?: PlatformShellOptions['slots'],
) {
  const posted = enterIframe();
  const wrapper = mountPlatformShell({ board, slots });
  await nextTick();
  postFromHost({ type: 'init', seat: 1 });
  postFromHost({ type: 'dev-debug-available', available: true });
  postFromHost({ type: 'dev-debug-toggle' });
  postFromHost({
    type: 'game_state',
    view: {
      flowState: { currentPlayer: 1, awaitingInput: true, availableActions: ['move'] },
      state: {
        view: {}, players: DEBUG_TABLE_PLAYERS, currentPlayer: 1, isMyTurn: true, availableActions: ['move'],
        ...seatState,
      },
    },
    winners: [],
  });
  // The shell loads the panel with a dynamic import, so wait for that to settle too.
  await flushPromises();
  const debugPanel = wrapper.findComponent(DebugPanel);
  if (!debugPanel.exists()) throw new Error('the debug panel did not open; the shell never saw dev-debug-toggle');
  return { wrapper, debugPanel, posted };
}
