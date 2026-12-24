import { createApp, h } from 'vue';
import { applyTheme } from '../../ui/theme.js';
import { readSafeAreaInsets } from '../../ui/safe-area.js';
import type { GameRules } from '../moves.js';
import type { Json } from '../state.js';
import type { FrameHostMessage, FramePageMessage, HostActionMessage, HostSettings } from '../frame-messages.js';
import { joinHostBar, type HostBarState } from './frame.js';
import { readInit } from './host-init.js';
import HostBar from './HostBar.vue';
import { lessonOf, tutorialOf } from '../tutorial.js';
import { lessonBroke, type FromLesson, type ToLesson } from './tutorial-worker.js';

const HOST = 'shufflewick';
// The game's table page, which the tutorial page frames beside itself.
const TABLE_PAGE = './index.html';
const PAGE = 'shufflewick-game';

// Its game_ready says it draws the host's bar; its game_over_shown means every lesson is passed, though no game is over.
type TutorialPageMessage =
  | { readonly source: typeof PAGE; readonly type: 'game_ready'; readonly hostBar: true }
  | { readonly source: typeof PAGE; readonly type: 'game_over_shown' }
  | HostActionMessage;

const STYLE = `
body { margin: 0; height: 100vh; height: 100dvh; box-sizing: border-box; display: flex; flex-direction: column;
  padding: 0 var(--safe-right, 0px) var(--safe-bottom, 0px) var(--safe-left, 0px); background: var(--bsg-bg); color: var(--bsg-ink); font-family: var(--bsg-font); }
.bs-tutorial-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding: calc(0.5rem + var(--safe-top, 0px)) 1rem 0.5rem;
  background: var(--bsg-surface); border-bottom: 1px solid var(--bsg-line); }
.bs-tutorial-bar__text { flex: 1 1 16rem; min-width: 0; margin: 0; overflow-wrap: anywhere; }
.bs-tutorial-bar__lessons { display: flex; gap: 0.5rem; align-items: center; min-width: 0; }
.bs-tutorial-bar__lessons select { min-width: 0; text-overflow: ellipsis; }
.bs-tutorial-bar__lessons select, .bs-tutorial-bar__lessons button { font: inherit; color: var(--bsg-ink); background: var(--bsg-bg); border: 1px solid var(--bsg-line); border-radius: 0.375rem; padding: 0.25rem 0.5rem; }
.bs-tutorial-bar__lessons button { cursor: pointer; }
.bs-tutorial-bar__progress { color: var(--bsg-ink-2); font-variant-numeric: tabular-nums; }
.bs-tutorial-bar__progress:empty { display: none; }
.bs-tutorial-bar__notice { flex-basis: 100%; min-width: 0; margin: 0; overflow-wrap: anywhere; color: var(--bsg-danger); }
.bs-tutorial-bar__notice:empty { display: none; }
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

const tablePage = (title: string): HTMLIFrameElement => element('iframe', { src: TABLE_PAGE, title });

// The bar with the host's items, the lessons to choose from and retry, the step's progress and its text, above the frame holding the game's table page, which draws no host bar of its own.
function mountLayout(title: string, hostBar: HostBarState, lessons: readonly { readonly id: string; readonly title: string }[]) {
  document.head.append(element('style', { textContent: STYLE }));
  const progress = element('span', { className: 'bs-tutorial-bar__progress' });
  const text = element('p', { className: 'bs-tutorial-bar__text' });
  text.setAttribute('aria-live', 'polite');
  const notice = element('p', { className: 'bs-tutorial-bar__notice' });
  notice.setAttribute('role', 'status');
  const picker = element('select', { hidden: lessons.length === 1 });
  picker.setAttribute('aria-label', 'Lesson');
  picker.append(...lessons.map(({ id, title: name }) => element('option', { value: id, textContent: name })));
  const retry = element('button', { type: 'button', textContent: 'Retry' });
  const controls = element('div', { className: 'bs-tutorial-bar__lessons' });
  controls.append(picker, retry);
  const bar = element('header', { className: 'bs-tutorial-bar' });
  bar.setAttribute('aria-label', 'Tutorial');
  const items = element('div', { className: 'bs-tutorial-bar__host' });
  createApp({ render: () => h(HostBar, { chrome: hostBar.chrome, onChoose: hostBar.choose }) }).mount(items);
  bar.append(items, controls, progress, text, notice);
  const frame = tablePage(title);
  document.body.append(bar, frame);
  return { progress, text, notice, picker, retry, frame };
}

// The lesson a link names with ?lesson=<id>, or the first, with what to tell the learner when the link names none of them.
function linkedLesson(lessons: readonly { readonly id: string }[]): { readonly id: string; readonly notice: string } {
  const asked = new URLSearchParams(location.search).get('lesson');
  if (asked === null || lessons.some(({ id }) => id === asked)) return { id: asked ?? lessons[0]!.id, notice: '' };
  return { id: lessons[0]!.id, notice: `There is no lesson "${asked}" in this tutorial, so it starts with the first.` };
}

type Request = Extract<FramePageMessage, { type: 'server_request' }>;
const ANSWERED: ReadonlySet<string> = new Set(['nextPick', 'play', 'undo']);

// A browser Worker is one.
export interface LessonWorker {
  postMessage(message: ToLesson): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<FromLesson>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

type Shown = Extract<FromLesson, { type: 'shown' }>['shown'];
// A lesson run, in its own worker; one started on Retry or a switch is shown only once its start answers.
type Run = { readonly id: string; readonly worker: LessonWorker; readonly begun: boolean };

// The lesson runs in a worker, so the bar still answers while its bot searches; a run that is ended is never heard from again.
export function mountTutorial(game: GameRules<unknown>, startWorker: () => LessonWorker): void {
  applyTheme();
  const { learner, lessons } = tutorialOf(game);
  const host = window.parent === window ? null : window.parent;
  const toHost = (message: TutorialPageMessage) => {
    host?.postMessage(message, '*');
  };
  const hostBar = joinHostBar(toHost);
  const { progress, text, notice, picker, retry, frame: firstFrame } = mountLayout(game.name, hostBar, lessons);
  let frame = firstFrame;
  const toFrame = (message: Unsourced<FrameHostMessage>) => {
    frame.contentWindow?.postMessage({ source: HOST, ...message }, location.origin);
  };
  const respond = (requestId: string, result: Extract<FrameHostMessage, { type: 'server_response' }>['result']) => toFrame({ type: 'server_response', requestId, result });
  const linked = linkedLesson(lessons);
  let id = linked.id;
  picker.value = id;
  const tell = (said: string): void => {
    notice.textContent = said;
  };
  tell(linked.notice);
  let current: Run | null = null;
  let starting: Run | null = null;
  // The move or undo the current run has yet to answer.
  let asked: { readonly requestId: string; readonly op: 'play' | 'undo' } | null = null;
  let shown: Shown | null = null;
  // The bar tells a played step's result only once the table page has played back its events, the ones sent with eventsId `playing`.
  let barred: Shown | null = null;
  let playing: number | null = null;
  let eventsSent = 0;
  let frameReady = false;
  let settings: HostSettings = {};
  // A lesson is no player's first game, so its table shows no first-turn tip.
  const tellSettings = () => toFrame({ type: 'init', ...settings, firstTurnTip: false });
  const passed = new Set<string>();
  let overTold = false;

  // Only a start or a learner's move can set the bot searching.
  const searching = (): boolean => {
    const run = starting ?? (asked?.op === 'play' ? current : null);
    return run !== null && lessonOf(game, run.id).bot !== undefined;
  };
  const drawBar = (): void => {
    progress.textContent = barred?.progress == null ? '' : `Step ${barred.progress.done + 1} of ${barred.progress.steps}`;
    // A step's text stays as it was while its move plays back, so the bar never tells again the instruction just followed.
    if (searching()) text.textContent = 'The bot is thinking…';
    else if (playing === null) text.textContent = barred?.text ?? '';
  };
  const sendState = (events?: readonly Json[]): void => {
    if (!frameReady || shown === null) return;
    if (events === undefined || events.length === 0) return toFrame({ type: 'game_state', view: shown.view, log: shown.log, isComplete: false, winners: [] });
    playing = ++eventsSent;
    toFrame({ type: 'game_state', view: shown.view, log: shown.log, events, eventsId: playing, isComplete: false, winners: [] });
  };

  const reveal = (): void => {
    playing = null;
    barred = shown;
    drawBar();
    if (overTold || passed.size < lessons.length) return;
    overTold = true;
    toHost({ source: PAGE, type: 'game_over_shown' });
  };

  const show = (next: Shown, events?: readonly Json[]): void => {
    shown = next;
    if (next.outcome?.passed !== undefined) passed.add(id);
    if (events !== undefined) tell('');
    playing = null;
    sendState(events);
    if (playing === null) reveal();
    else drawBar();
  };

  // Each run begun from the bar is a fresh run from its own position, on a fresh table page, named in the address so it can be linked to.
  const adopt = (run: Run, next: Shown): void => {
    current?.worker.terminate();
    current = run;
    asked = null;
    id = run.id;
    picker.value = id;
    if (run.begun) {
      tell('');
      const address = new URL(location.href);
      address.searchParams.set('lesson', id);
      history.replaceState(history.state, '', address);
      frameReady = false;
      // A new frame, not a reload, since a reloaded frame keeps its window and the page it replaces could still be heard through it.
      const fresh = tablePage(game.name);
      frame.replaceWith(fresh);
      frame = fresh;
    }
    show(next);
  };

  // A lesson that cannot start is the author's to fix: the learner is told why, and keeps the lesson they had.
  const startHeard = (run: Run, message: FromLesson): void => {
    starting = null;
    if (message.type === 'shown') return adopt(run, message.shown);
    run.worker.terminate();
    picker.value = id;
    if (message.type === 'broke') tell(message.reason);
    drawBar();
  };

  const heard = (run: Run, message: FromLesson): void => {
    if (run === starting) return startHeard(run, message);
    if (run !== current) return;
    if (message.type === 'shown') return show(message.shown, message.events);
    if (message.type === 'broke') return tell(message.reason);
    if (message.requestId === asked?.requestId) asked = null;
    drawBar();
    respond(message.requestId, message.result);
  };

  // A worker that fails outside a request ends its run: the move it owed is answered as unreachable, and the learner may retry.
  const died = (run: Run, reason: string): void => {
    if (run === starting) return startHeard(run, { type: 'broke', reason });
    if (run !== current) return;
    run.worker.terminate();
    current = null;
    tell(reason);
    if (asked !== null) toFrame({ type: 'server_unreachable', requestId: asked.requestId });
    asked = null;
    drawBar();
  };

  const begin = (chosen: string, begun: boolean): void => {
    starting?.worker.terminate();
    const run: Run = { id: chosen, worker: startWorker(), begun };
    starting = run;
    run.worker.addEventListener('message', ({ data }) => heard(run, data));
    run.worker.addEventListener('error', (event) => died(run, lessonBroke(new Error(event.message || 'its rules could not be loaded.'))));
    run.worker.postMessage({ type: 'start', lesson: chosen });
    drawBar();
  };
  picker.addEventListener('change', () => begin(picker.value, true));
  // Retry starts again the lesson the list names, the one starting if the learner just chose it.
  retry.addEventListener('click', () => begin(picker.value, true));

  // Why the page takes no request now, or null when the lesson shown can answer it.
  const refusal = (op: Request['op']): string | null => {
    if (!ANSWERED.has(op)) return `The tutorial answers nextPick, play and undo, not ${String(op)}.`;
    if (current === null && starting === null) return notice.textContent;
    if (starting === null && asked === null) return null;
    return searching() ? 'Wait until the bot has moved.' : 'Wait until the lesson is ready.';
  };

  const answer = ({ requestId, op, payload }: Request): void => {
    const refused = refusal(op);
    if (refused !== null) return respond(requestId, { ok: false, reason: refused });
    if (op !== 'nextPick') asked = { requestId, op };
    current!.worker.postMessage({ type: 'request', requestId, op, payload } as ToLesson);
    drawBar();
  };

  const fromFrame = (message: Partial<FramePageMessage>): void => {
    if (message.type === 'server_request') return answer(message as Request);
    if (message.type === 'playback') {
      if (message.playing === false && message.eventsId === playing) reveal();
      return;
    }
    if (message.type !== 'game_ready') return;
    frameReady = true;
    tellSettings();
    // This page draws the host's bar, so the learner's table gets none and keeps no corner for one.
    toFrame({ type: 'host_chrome', items: [] });
    // A tutorial's seats are its script's, with no player's name to show.
    toFrame({ type: 'roster', viewer: learner, players: Array.from({ length: game.players.min }, (_, index) => ({ seat: index + 1, name: `Seat ${index + 1}` })) });
    sendState();
    // A reloaded table page plays back nothing it was sent before.
    if (playing !== null) reveal();
  };

  const fromHost = (message: Record<string, unknown>): void => {
    if (message.type === 'init') {
      // The learner's table takes the host's settings, now or once it is ready; one left out keeps what was sent before.
      const read = readInit(message);
      if (typeof read === 'string') return console.error(read);
      settings = { ...settings, ...read };
      applyTheme(read.theme, { scheme: read.scheme });
      if (frameReady) tellSettings();
    } else if (message.type === 'safe_area') takeSafeArea(message);
    else if (message.type === 'host_chrome') hostBar.take(message);
  };

  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as Record<string, unknown> | null;
    if (event.source === frame.contentWindow && data?.source === PAGE) fromFrame(data);
    else if (host !== null && event.source === host && data?.source === HOST) fromHost(data);
  });

  begin(id, false);
  toHost({ source: PAGE, type: 'game_ready', hostBar: true });
}
