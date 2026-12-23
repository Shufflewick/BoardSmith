import type { ActionPanelSeed } from '../../ui/composables/actionPanel.js';
import { BSG_KEY_RE } from '../../ui/theme.js';

// The settings a host's init gives the page it frames; each is left out to keep what the page has.
export interface HostSettings {
  readonly theme?: Readonly<Record<string, string>>;
  readonly scheme?: 'light' | 'dark' | 'auto';
  // Whether the Action Panel starts open for a player who has never chosen, such as from their account.
  readonly actionPanel?: ActionPanelSeed;
  // Whether the game's first-turn tip may show; a tutorial sends false.
  readonly firstTurnTip?: boolean;
}

type Fields = { readonly [field: string]: unknown };

// A plain object only: a posted Map or Date has no entries, so it would pass as an empty theme.
const isTheme = (theme: unknown): theme is Record<string, string> =>
  typeof theme === 'object' && theme !== null && Object.getPrototypeOf(theme) === Object.prototype && Object.entries(theme).every(([key, value]) => BSG_KEY_RE.test(key) && typeof value === 'string');

const CHECKS: readonly { readonly valid: (fields: Fields) => boolean; readonly problem: string }[] = [
  { valid: ({ theme }) => theme === undefined || isTheme(theme), problem: "theme must map --bsg- custom properties to text, such as { '--bsg-accent': '#00d9ff' }." },
  { valid: ({ scheme }) => scheme === undefined || scheme === 'light' || scheme === 'dark' || scheme === 'auto', problem: "scheme must be 'light', 'dark' or 'auto'." },
  { valid: ({ actionPanel }) => actionPanel === undefined || actionPanel === 'open' || actionPanel === 'closed', problem: "actionPanel must be 'open' or 'closed'." },
  { valid: ({ firstTurnTip }) => firstTurnTip === undefined || typeof firstTurnTip === 'boolean', problem: 'firstTurnTip must be true or false.' },
];

// The settings a host's init message gives, only those it sends, or why the page ignores the whole message.
export function readInit(received: object): HostSettings | string {
  const message = received as Fields;
  const problem = CHECKS.find(({ valid }) => !valid(message))?.problem;
  if (problem !== undefined) return `[boardsmith] The host's init was ignored, so the page keeps the theme and settings it had: ${problem}`;
  const { theme, scheme, actionPanel, firstTurnTip } = message as HostSettings;
  return { ...(theme && { theme: { ...theme } }), ...(scheme && { scheme }), ...(actionPanel && { actionPanel }), ...(firstTurnTip !== undefined && { firstTurnTip }) };
}
