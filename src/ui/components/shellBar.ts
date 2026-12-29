// The utility items the shell draws in its phone bar and sidebar footer: the host's (#2083) beside the shell's own Actions and Game controls (#2084).
import type { InjectionKey } from 'vue';
import type { HostAction, HostChrome } from '../host/format.js';

// A short landscape phone, which always gets the sidebar's rail; a short desktop window does not.
export const SHORT_LANDSCAPE_PHONE = '(orientation: landscape) and (height <= 600px) and (pointer: coarse)';

// Told when the game's controls menu closes, so the phone menu it was opened from closes too.
export const CONTROLS_CLOSED_KEY: InjectionKey<() => void> = Symbol('boardsmith:controls-closed');

// reload_update is the host's update notice, drawn over the board rather than as a bar item.
export type HostBarItem = Exclude<HostAction, 'reload_update'>;

export type BarItem = HostBarItem | 'actions' | 'controls';

// Highest first: on a narrow phone the lowest go into the overflow menu. The close chevron is pinned and never overflows.
const PRIORITY: readonly BarItem[] = ['help', 'actions', 'home', 'chat', 'messages', 'leave', 'report_bug', 'copy_lesson_link', 'controls'];

// Left to right, home anchored at the start and the destructive Leave last before the gear.
const DISPLAY: readonly BarItem[] = ['home', 'actions', 'help', 'chat', 'messages', 'copy_lesson_link', 'report_bug', 'leave', 'controls'];

const HOST_ITEM_LABELS: Readonly<Record<HostBarItem, string>> = {
  home: 'Back to Shufflewick',
  help: 'Rules and tutorials',
  chat: 'Table chat',
  messages: 'Messages',
  leave: 'Leave table',
  report_bug: 'Report a bug',
  copy_lesson_link: 'Copy lesson link',
};

// What the shell says of the host's connection when it is not good; the tone names the dot's colour.
const HOST_CONNECTION_NOTES = {
  slow: { tone: 'slow', title: 'Your connection is slow.' },
  lost: { tone: 'lost', title: 'Your connection was lost. Reconnecting...' },
} as const;

export const hostConnectionNote = (chrome: HostChrome | null) => {
  const connection = chrome?.connection;
  return connection === 'slow' || connection === 'lost' ? HOST_CONNECTION_NOTES[connection] : null;
};

// Whether HostNotice shows: the host has a notice or an update waiting.
export const noticeWaiting = (chrome: HostChrome | null) => chrome !== null && (chrome.notice !== undefined || chrome.items.includes('reload_update'));

// The words HostNotice shows for the host's waiting update.
export const UPDATE_WAITING = 'A new version of the game is ready.';

const isHostBarItem = (action: HostAction): action is HostBarItem => action !== 'reload_update';

// The host's items, in display order; none outside a host.
export function hostBarItems(chrome: HostChrome | null): HostBarItem[] {
  const offered = new Set((chrome?.items ?? []).filter(isHostBarItem));
  return DISPLAY.filter((item): item is HostBarItem => offered.has(item as HostBarItem));
}

// Every item the phone bar may show, highest priority first.
export function barByPriority(chrome: HostChrome | null, hasControls: boolean): BarItem[] {
  const host = new Set<BarItem>(hostBarItems(chrome));
  return PRIORITY.filter((item) => host.has(item) || item === 'actions' || (item === 'controls' && hasControls));
}

export const inDisplayOrder = (items: readonly BarItem[]): BarItem[] => DISPLAY.filter((item) => items.includes(item));

// What the Actions item says and does, which only the shell knows.
export interface ActionsState {
  readonly name: string;
  readonly attention: boolean;
  readonly expanded: boolean;
  // Held open because the board cannot offer every move now, so the control cannot close it.
  readonly forced: boolean;
}

// The props of the button an item draws as, for ShellButton. Game controls are the game's own menu button, so its entry only sizes the measuring row.
export function barButton(item: BarItem, chrome: HostChrome | null, actions: ActionsState) {
  if (item === 'actions') {
    return { icon: item, label: 'Actions', showLabel: true, name: actions.name, attention: actions.attention, expanded: actions.expanded, disabled: actions.forced, controls: 'bs-actionbar' };
  }
  if (item === 'controls') return { icon: item, label: 'Game controls' };
  return hostButton(item, chrome);
}

export const hostButton = (item: HostBarItem, chrome: HostChrome | null) =>
  ({ icon: item, label: HOST_ITEM_LABELS[item], unread: unreadFor(item, chrome), href: item === 'help' ? chrome?.helpUrl : undefined });

export function unreadFor(item: BarItem, chrome: HostChrome | null): number {
  if (item === 'chat' || item === 'messages') return chrome?.unread?.[item] ?? 0;
  return 0;
}

// How many of the items, by priority, the bar shows: all when they fit, else as many as fit beside the overflow button.
export function fitBar(costs: readonly number[], room: number, menuCost: number): number {
  if (costs.reduce((sum, cost) => sum + cost, 0) <= room) return costs.length;
  let left = room - menuCost;
  const shown = costs.findIndex((cost) => (left -= cost) < 0);
  return shown === -1 ? costs.length : shown;
}
