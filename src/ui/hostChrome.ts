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

const UNREAD_KEYS: readonly unknown[] = ['chat', 'messages'];
const isItems = (items: unknown): items is HostAction[] => Array.isArray(items) && items.every(isHostAction) && new Set(items).size === items.length;
const isUnread = (unread: unknown) => isFields(unread) && Object.entries(unread).every(([key, count]) => UNREAD_KEYS.includes(key) && isCount(count));
const isLine = (text: unknown) => typeof text === 'string' && text.trim() !== '';
const optional = (key: string, check: (value: unknown) => boolean) => (fields: Fields) => fields[key] === undefined || check(fields[key]);

const CHROME_KEYS = ['items', 'unread', 'connection', 'helpUrl', 'notice', 'theme'] as const satisfies readonly (keyof HostChrome)[];

// In order, so a later check may rely on items being read.
const CHECKS: readonly { readonly valid: (fields: Fields) => boolean; readonly problem: string }[] = [
  { valid: ({ items }) => isItems(items), problem: `items must list each item at most once, from ${listed(HOST_ACTIONS)}; send [] to offer none.` },
  { valid: optional('unread', isUnread), problem: 'unread must be { chat?, messages? }, each a whole number of 0 or more.' },
  { valid: optional('connection', (connection) => (HOST_CONNECTIONS as readonly unknown[]).includes(connection)), problem: `connection must be one of ${listed(HOST_CONNECTIONS)}.` },
  { valid: optional('helpUrl', (url) => typeof url === 'string' && /^https?:\/\/\S+$/.test(url)), problem: 'helpUrl must be an http:// or https:// address.' },
  { valid: ({ items, helpUrl }) => helpUrl === undefined || (items as HostAction[]).includes('help'), problem: "helpUrl is where the Help item opens, so items must include 'help' to send one." },
  { valid: optional('notice', isLine), problem: 'notice must be text that is not blank; leave it out for none.' },
  { valid: optional('theme', isThemeTokens), problem: "theme must be an object of --bsg-* tokens, e.g. { '--bsg-accent': '#00d9ff' }." },
];

// The bar a host's host_chrome message offers, with only its own fields, or why the page ignores the message.
export function readHostChrome(received: object): HostChrome | string {
  // Typed or not, a message off the wire is unchecked until read here.
  const message = received as Fields;
  const problem = CHECKS.find(({ valid }) => !valid(message))?.problem;
  if (problem !== undefined) return `[boardsmith] The host's host_chrome message was ignored, so the page keeps the bar it had: ${problem}`;
  return Object.fromEntries(CHROME_KEYS.filter((key) => message[key] !== undefined).map((key) => [key, message[key]])) as unknown as HostChrome;
}

// The action a frame's host_action message asks for, or why it is not passed on.
export function readHostAction({ action }: Fields): { action: HostAction } | string {
  if (isHostAction(action)) return { action };
  return `[boardsmith] A host_action message was not passed to the host: action must be one of ${listed(HOST_ACTIONS)}, not ${typeof action === 'string' ? JSON.stringify(action) : String(typeof action)}.`;
}
