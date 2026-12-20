// The utility bar a game frame draws for its host, shared by every frame protocol (#2083). Imports nothing, so boardsmith/realtime/protocol can carry it to a relay with no DOM.

// What a frame may ask its host to do. A frame names an action and never a URL, so a framed game cannot send its host anywhere or change anything on its own.
export const HOST_ACTIONS = ['home', 'help', 'chat', 'messages', 'report_bug', 'leave', 'copy_lesson_link', 'reload_update'] as const;

export type HostAction = (typeof HOST_ACTIONS)[number];

const HOST_CONNECTIONS = ['good', 'slow', 'lost'] as const;

export type HostConnection = (typeof HOST_CONNECTIONS)[number];

// The host offers `reload_update` only while an update is waiting, so the item is the update notice.
export interface HostChrome {
  readonly items: readonly HostAction[];
  readonly unread?: { readonly chat?: number; readonly messages?: number };
  readonly connection?: HostConnection;
  // Where Help opens; without it, Help asks the host with host_action 'help'.
  readonly helpUrl?: string;
  // A line about pacing or bots at work, e.g. 'Bots are taking their turns'.
  readonly notice?: string;
  // --bsg-* token overrides for the bar alone.
  readonly theme?: Readonly<Record<string, string>>;
}

type Fields = { readonly [key: string]: unknown };

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
const isHostAction = (value: unknown): value is HostAction => (HOST_ACTIONS as readonly unknown[]).includes(value);
const listed = (names: readonly string[]) => names.map((name) => `'${name}'`).join(', ');

export const isThemeTokens = (value: unknown): value is Record<string, string> =>
  isFields(value) && Object.entries(value).every(([token, setting]) => token.startsWith('--bsg-') && typeof setting === 'string');

const UNREAD_KEYS: readonly string[] = ['chat', 'messages'];

function hostChromeProblem({ items, unread, connection, helpUrl, notice, theme }: Fields): string | null {
  if (!Array.isArray(items) || !items.every(isHostAction) || new Set(items).size !== items.length) {
    return `items must list each item at most once, from ${listed(HOST_ACTIONS)}; send [] to offer none.`;
  }
  if (unread !== undefined && !(isFields(unread) && Object.entries(unread).every(([key, count]) => UNREAD_KEYS.includes(key) && isCount(count)))) {
    return 'unread must be { chat?, messages? }, each a whole number of 0 or more.';
  }
  if (connection !== undefined && !(HOST_CONNECTIONS as readonly unknown[]).includes(connection)) return `connection must be one of ${listed(HOST_CONNECTIONS)}.`;
  if (helpUrl !== undefined && !(typeof helpUrl === 'string' && /^https?:\/\/\S+$/.test(helpUrl))) return 'helpUrl must be an http:// or https:// address.';
  if (helpUrl !== undefined && !items.includes('help')) return "helpUrl is where the Help item opens, so items must include 'help' to send one.";
  if (notice !== undefined && !(typeof notice === 'string' && notice.trim() !== '')) return 'notice must be text that is not blank; leave it out for none.';
  if (theme !== undefined && !isThemeTokens(theme)) return "theme must be an object of --bsg-* tokens, e.g. { '--bsg-accent': '#00d9ff' }.";
  return null;
}

// The bar a host's host_chrome message offers, with only its own fields, or why the page ignores the message.
export function readHostChrome(message: Fields): HostChrome | string {
  const problem = hostChromeProblem(message);
  if (problem !== null) return `[boardsmith] The host's host_chrome message was ignored, so the page keeps the bar it had: ${problem}`;
  const { items, unread, connection, helpUrl, notice, theme } = message as unknown as HostChrome;
  return {
    items,
    ...(unread !== undefined && { unread }),
    ...(connection !== undefined && { connection }),
    ...(helpUrl !== undefined && { helpUrl }),
    ...(notice !== undefined && { notice }),
    ...(theme !== undefined && { theme }),
  };
}

// The action a frame's host_action message asks for, or why it is not passed on.
export function readHostAction({ action }: Fields): { action: HostAction } | string {
  if (isHostAction(action)) return { action };
  return `[boardsmith] A host_action message was not passed to the host: action must be one of ${listed(HOST_ACTIONS)}, not ${typeof action === 'string' ? JSON.stringify(action) : String(typeof action)}.`;
}
