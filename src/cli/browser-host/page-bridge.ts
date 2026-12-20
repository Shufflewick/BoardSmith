import {
  TABLE_HOST_SOURCE,
  TABLE_PAGE_SOURCE,
  type TableHostMessage,
  type TableLook,
  type TablePageMessage,
  type Unchecked,
} from '../../ui/tableProtocol.js';
import { readHostAction, readHostChrome, type HostChrome } from '../../ui/hostChrome.js';
import { applyTheme } from '../../ui/theme.js';
import { readSafeAreaInsets, type SafeAreaInsets } from '../../ui/safe-area.js';

const HEARTBEAT_MS = 3000;
const SCHEMES: readonly unknown[] = ['light', 'dark', 'auto'] satisfies TableLook['scheme'][];

type Posted = { source?: unknown; type?: unknown } | null;

export function createElement<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  text?: string,
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (text !== undefined) made.textContent = text;
  return made;
}

// The look a host's theme message carries, or why the page ignores it.
export function readLook({ theme, scheme }: Unchecked<TableLook>, messageType: string): TableLook | string {
  const ignored = `[boardsmith] The host's ${messageType} message was ignored, so the page keeps the look it had: `;
  if (scheme !== undefined && !SCHEMES.includes(scheme)) return `${ignored}scheme must be 'light', 'dark' or 'auto', not ${JSON.stringify(scheme)}.`;
  if (theme !== undefined && (typeof theme !== 'object' || theme === null || Array.isArray(theme))) {
    return `${ignored}theme must be an object of --bsg-* tokens, e.g. { '--bsg-accent': '#00d9ff' }.`;
  }
  return { ...(theme !== undefined && { theme: theme as Record<string, string> }), ...(scheme !== undefined && { scheme: scheme as TableLook['scheme'] }) };
}

// applyTheme never removes a token, so the games get every token the page holds.
export function mergeLook(current: TableLook, next: TableLook): TableLook {
  const theme = { ...current.theme, ...next.theme };
  return { ...current, ...next, ...(Object.keys(theme).length > 0 && { theme }) };
}

export interface SurfaceBridgeOptions<HostMsg> {
  root: HTMLElement;
  window: Window;
  host: Window | null;
  topInsetTaken?: boolean;
  gameFrame: () => HTMLIFrameElement | null;
  onGameMessage: (message: TablePageMessage) => void;
  onHostMessage: (message: HostMsg) => void;
  onLookChange: (look: TableLook) => void;
  // For a page that draws the host's bar over its own views.
  onChromeChange?: (chrome: HostChrome) => void;
}

export interface SurfaceBridge {
  toGame: (message: TableHostMessage) => void;
  greetGame: () => void;
  look: () => TableLook;
  takeInsets: (message: Partial<TableHostMessage>) => void;
  takeLook: (message: Unchecked<TableLook>, messageType: string) => void;
}

// Shared postMessage, safe-area, theme, host bar and heartbeat plumbing for browser-hosted game surfaces (tutorial.html and solo.html).
export function createSurfaceBridge<HostMsg>(options: SurfaceBridgeOptions<HostMsg>): SurfaceBridge {
  const { root, window, host, topInsetTaken = false, gameFrame } = options;
  let insets: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  let currentLook: TableLook = {};
  let chrome: HostChrome | null = null;

  const toGame = (message: TableHostMessage) => gameFrame()?.contentWindow?.postMessage(message, window.location.origin);
  const insetsForGame = (): SafeAreaInsets => (topInsetTaken ? { ...insets, top: 0 } : { ...insets });
  const greetGame = (): void => {
    toGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' });
    toGame({ source: TABLE_HOST_SOURCE, type: 'safe_area', ...insetsForGame() });
    if (chrome !== null) toGame({ source: TABLE_HOST_SOURCE, type: 'host_chrome', ...chrome });
  };

  function takeInsets(message: Partial<TableHostMessage>): void {
    const read = readSafeAreaInsets(message);
    if (typeof read === 'string') return console.error(read);
    insets = read;
    for (const [side, inset] of Object.entries(insets)) root.style.setProperty(`--safe-${side}`, `${inset}px`);
    toGame({ source: TABLE_HOST_SOURCE, type: 'safe_area', ...insetsForGame() });
  }

  function takeLook(message: Unchecked<TableLook>, messageType: string): void {
    const read = readLook(message, messageType);
    if (typeof read === 'string') return console.error(read);
    currentLook = mergeLook(currentLook, read);
    applyTheme(read.theme, { scheme: read.scheme });
    options.onLookChange(currentLook);
  }

  function takeChrome(message: Record<string, unknown>): void {
    const read = readHostChrome(message);
    if (typeof read === 'string') return console.error(read);
    chrome = read;
    toGame({ source: TABLE_HOST_SOURCE, type: 'host_chrome', ...chrome });
    options.onChromeChange?.(chrome);
  }

  // Rebuilt from the one field read, so nothing else a game puts on the message reaches the host.
  function passAction(message: Record<string, unknown>): void {
    const read = readHostAction(message);
    if (typeof read === 'string') return console.error(read);
    host?.postMessage({ source: TABLE_PAGE_SOURCE, type: 'host_action', action: read.action } satisfies TablePageMessage, '*');
  }

  const isFromGame = (event: MessageEvent<Posted>) => {
    const frame = gameFrame();
    return frame !== null && event.source === frame.contentWindow && event.origin === window.location.origin && event.data?.source === TABLE_PAGE_SOURCE;
  };
  const isFromHost = (event: MessageEvent<Posted>) => host !== null && event.source === host && event.data?.source === TABLE_HOST_SOURCE;

  window.addEventListener('message', (event: MessageEvent<Posted>) => {
    if (isFromGame(event)) {
      if (event.data?.type === 'host_action') passAction(event.data);
      else options.onGameMessage(event.data as TablePageMessage);
    } else if (isFromHost(event)) {
      if (event.data?.type === 'host_chrome') takeChrome(event.data);
      else options.onHostMessage(event.data as HostMsg);
    }
  });

  window.setInterval(() => toGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' }), HEARTBEAT_MS);

  return { toGame, greetGame, look: () => currentLook, takeInsets, takeLook };
}
