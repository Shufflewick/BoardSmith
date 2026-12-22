import { createApp, h } from 'vue';
import { applyTheme } from '../../ui/theme.js';
import { readSafeAreaInsets } from '../../ui/safe-area.js';
import type { GameRules } from '../moves.js';
import type { Json } from '../state.js';
import { joinHostBar, type FrameHostMessage, type FramePageMessage, type HostActionMessage, type HostBarState } from './frame.js';
import { readInit, type HostSettings } from './host-init.js';
import HostBar from './HostBar.vue';
import { createTutorialTable } from './tutorial-table.js';

const HOST = 'shufflewick';
const PAGE = 'shufflewick-game';

// Its game_ready says it draws the host's bar; its game_over_shown means the tutorial's last step is made, though the game itself is not over.
type TutorialPageMessage =
  | { readonly source: typeof PAGE; readonly type: 'game_ready'; readonly hostBar: true }
  | { readonly source: typeof PAGE; readonly type: 'game_over_shown' }
  | HostActionMessage;

const STYLE = `
body { margin: 0; height: 100vh; height: 100dvh; box-sizing: border-box; display: flex; flex-direction: column;
  padding: 0 var(--safe-right, 0px) var(--safe-bottom, 0px) var(--safe-left, 0px); background: var(--bsg-bg); color: var(--bsg-ink); font-family: var(--bsg-font); }
.bs-tutorial-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding: calc(0.5rem + var(--safe-top, 0px)) 1rem 0.5rem;
  background: var(--bsg-surface); border-bottom: 1px solid var(--bsg-line); }
.bs-tutorial-bar__text { flex: 1 1 16rem; margin: 0; }
.bs-tutorial-bar__progress { color: var(--bsg-ink-2); font-variant-numeric: tabular-nums; }
.bs-tutorial-bar__host { flex-basis: 100%; }
.bs-tutorial-bar__host:empty { display: none; }
iframe { flex: 1; min-height: 0; width: 100%; border: 0; }`;

type Unsourced<M> = M extends unknown ? Omit<M, 'source'> : never;

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}): HTMLElementTagNameMap[K] =>
  Object.assign(document.createElement(tag), props);

// The host's safe area, kept clear by the bar's top and the page's other edges.
function takeSafeArea(message: Record<string, unknown>): void {
  const insets = readSafeAreaInsets(message);
  if (typeof insets === 'string') return console.error(insets);
  for (const [side, inset] of Object.entries(insets)) document.documentElement.style.setProperty(`--safe-${side}`, `${inset}px`);
}

// The bar with the host's items, the step to make and its progress, above the frame holding the game's table page, which draws no host bar of its own.
function mountLayout(title: string, hostBar: HostBarState) {
  document.head.append(element('style', { textContent: STYLE }));
  const progress = element('span', { className: 'bs-tutorial-bar__progress' });
  const text = element('p', { className: 'bs-tutorial-bar__text' });
  text.setAttribute('aria-live', 'polite');
  const bar = element('header', { className: 'bs-tutorial-bar' });
  bar.setAttribute('aria-label', 'Tutorial');
  const items = element('div', { className: 'bs-tutorial-bar__host' });
  createApp({ render: () => h(HostBar, { chrome: hostBar.chrome, onChoose: hostBar.choose }) }).mount(items);
  bar.append(items, progress, text);
  const frame = element('iframe', { src: './index.html', title });
  document.body.append(bar, frame);
  return { progress, text, frame };
}

type Request = Extract<FramePageMessage, { type: 'server_request' }>;

export function mountTutorial(game: GameRules<unknown>): void {
  applyTheme();
  const table = createTutorialTable(game);
  const host = window.parent === window ? null : window.parent;
  const toHost = (message: TutorialPageMessage) => host?.postMessage(message, '*');
  const hostBar = joinHostBar(toHost);
  const { progress, text, frame } = mountLayout(game.name, hostBar);
  const toFrame = (message: Unsourced<FrameHostMessage>) => frame.contentWindow?.postMessage({ source: HOST, ...message }, location.origin);
  let frameReady = false;
  let toldOver = false;
  let settings: HostSettings = {};

  const show = (events?: readonly Json[]): void => {
    const shown = table.shown();
    progress.textContent = `Step ${Math.min(shown.done + 1, shown.steps)} of ${shown.steps}`;
    text.textContent = shown.text ?? 'Tutorial complete.';
    if (frameReady) toFrame({ type: 'game_state', view: shown.view, log: shown.log, ...(events && { events }), isComplete: false, winners: [] });
    if (shown.text === null && !toldOver) {
      toldOver = true;
      toHost({ source: PAGE, type: 'game_over_shown' });
    }
  };

  const answer = ({ requestId, op, payload }: Request): void => {
    if (op !== 'nextPick' && op !== 'play' && op !== 'undo') {
      return toFrame({ type: 'server_response', requestId, result: { ok: false, reason: `The tutorial answers nextPick, play and undo, not ${String(op)}.` } });
    }
    if (op === 'nextPick') return toFrame({ type: 'server_response', requestId, result: table.nextPick(payload) });
    // The new view goes before the answer, as the platform's table sends it.
    if (op === 'undo') {
      const undone = table.undo(payload);
      if (undone.ok) show();
      return toFrame({ type: 'server_response', requestId, result: undone });
    }
    const played = table.play(payload);
    if (!played.ok) return toFrame({ type: 'server_response', requestId, result: played });
    show(played.events as readonly Json[]);
    toFrame({ type: 'server_response', requestId, result: { ok: true } });
  };

  const fromFrame = (message: Partial<FramePageMessage>): void => {
    if (message.type === 'server_request') return answer(message as Request);
    if (message.type !== 'game_ready') return;
    frameReady = true;
    toFrame({ type: 'init', ...settings });
    // This page draws the host's bar, so the learner's table gets none and keeps no corner for one.
    toFrame({ type: 'host_chrome', items: [] });
    // A tutorial's seats are its script's, with no player's name to show.
    toFrame({ type: 'roster', viewer: table.learner, players: table.seats.map((seat) => ({ seat, name: `Seat ${seat}` })) });
    show();
  };

  const fromHost = (message: Record<string, unknown>): void => {
    if (message.type === 'init') {
      // The learner's table takes the host's settings, now or once it is ready; one left out keeps what was sent before.
      const read = readInit(message);
      if (typeof read === 'string') return console.error(read);
      settings = { ...settings, ...read };
      applyTheme(read.theme, { scheme: read.scheme });
      if (frameReady) toFrame({ type: 'init', ...settings });
    } else if (message.type === 'safe_area') takeSafeArea(message);
    else if (message.type === 'host_chrome') hostBar.take(message);
  };

  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as Record<string, unknown> | null;
    if (event.source === frame.contentWindow && data?.source === PAGE) fromFrame(data);
    else if (host !== null && event.source === host && data?.source === HOST) fromHost(data);
  });

  show();
  toHost({ source: PAGE, type: 'game_ready', hostBar: true });
}
