import { applyTheme } from '../../ui/theme.js';
import { readSafeAreaInsets } from '../../ui/safe-area.js';
import type { GameRules } from '../moves.js';
import type { FrameHostMessage, FramePageMessage } from './frame.js';
import { createTutorialTable } from './tutorial-table.js';

const HOST = 'shufflewick';
const PAGE = 'shufflewick-game';

/** What tutorial.html tells the host page that frames it. Its game_over_shown means the last step is made, not that the game is over. */
export type TutorialPageMessage = { readonly source: typeof PAGE; readonly type: 'game_ready' | 'game_over_shown' };

const STYLE = `
body { margin: 0; height: 100vh; height: 100dvh; box-sizing: border-box; display: flex; flex-direction: column;
  padding: 0 var(--safe-right, 0px) var(--safe-bottom, 0px) var(--safe-left, 0px); background: var(--bsg-bg); color: var(--bsg-ink); font-family: var(--bsg-ui, system-ui, sans-serif); }
.bs-tutorial-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding: calc(0.5rem + var(--safe-top, 0px)) 1rem 0.5rem;
  background: var(--bsg-surface); border-bottom: 1px solid var(--bsg-line); }
.bs-tutorial-bar__text { flex: 1 1 16rem; margin: 0; }
.bs-tutorial-bar__progress { color: var(--bsg-ink-2); font-variant-numeric: tabular-nums; }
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

// The bar with the step to make, its progress and Undo, above the frame holding the game's table page.
function mountLayout(title: string) {
  document.head.append(element('style', { textContent: STYLE }));
  const progress = element('span', { className: 'bs-tutorial-bar__progress' });
  const text = element('p', { className: 'bs-tutorial-bar__text' });
  text.setAttribute('aria-live', 'polite');
  const undo = element('button', { type: 'button', textContent: 'Undo' });
  const bar = element('header', { className: 'bs-tutorial-bar' });
  bar.setAttribute('aria-label', 'Tutorial');
  bar.append(progress, text, undo);
  const frame = element('iframe', { src: './index.html', title });
  document.body.append(bar, frame);
  return { progress, text, undo, frame };
}

type Request = Extract<FramePageMessage, { type: 'server_request' }>;

/** Play a boardsmith/next game's tutorial in this page: a bar with the step to make, above the game's table page in a frame, whose rules run here. */
export function mountTutorial(game: GameRules<unknown>): void {
  applyTheme();
  const table = createTutorialTable(game);
  const host = window.parent === window ? null : window.parent;
  const toHost = (type: TutorialPageMessage['type']) => host?.postMessage({ source: PAGE, type } satisfies TutorialPageMessage, '*');
  const { progress, text, undo, frame } = mountLayout(game.name);
  const toFrame = (message: Unsourced<FrameHostMessage>) => frame.contentWindow?.postMessage({ source: HOST, ...message }, location.origin);
  let frameReady = false;
  let toldOver = false;

  const show = (): void => {
    const shown = table.shown();
    progress.textContent = `Step ${Math.min(shown.done + 1, shown.steps)} of ${shown.steps}`;
    text.textContent = shown.text ?? 'Tutorial complete.';
    undo.hidden = !shown.canUndo;
    if (frameReady) toFrame({ type: 'game_state', view: shown.view, log: shown.log, isComplete: false, winners: [] });
    if (shown.text === null && !toldOver) {
      toldOver = true;
      toHost('game_over_shown');
    }
  };

  undo.addEventListener('click', () => {
    if (table.undo().ok) show();
  });

  const answer = ({ requestId, op, payload }: Request): void => {
    if (op !== 'nextPick' && op !== 'play') {
      return toFrame({ type: 'server_response', requestId, result: { ok: false, reason: `The tutorial answers nextPick and play, not ${String(op)}.` } });
    }
    const result = op === 'nextPick' ? table.nextPick(payload) : table.play(payload as Extract<Request, { op: 'play' }>['payload']);
    // The new view goes before the answer, as the platform's table sends it.
    if (op === 'play' && result.ok) show();
    toFrame({ type: 'server_response', requestId, result });
  };

  const fromFrame = (message: Partial<FramePageMessage>): void => {
    if (message.type === 'server_request') return answer(message as Request);
    if (message.type !== 'game_ready') return;
    frameReady = true;
    toFrame({ type: 'init', seat: table.learner });
    show();
  };

  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as Record<string, unknown> | null;
    if (event.source === frame.contentWindow && data?.source === PAGE) fromFrame(data);
    else if (host !== null && event.source === host && data?.source === HOST && data.type === 'safe_area') takeSafeArea(data);
  });

  show();
  toHost('game_ready');
}
