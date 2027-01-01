// The dev host page for a @boardsmith/engine/stepped game: it frames the table page and speaks to it as the Pub's play page does.
import { createApp, h, shallowReactive } from 'vue';
import { themeCSS } from '../../ui/theme.js';
import type { FromPage } from '../../ui/host/format.js';
import { framePage } from '../../ui/host/frame-page.js';
import type { Json } from '../../stepped/index.js';
import type { SeatMode, ToPage } from '../commands/stepped-dev-host.js';
import type { Deal, DevTableShown } from './stepped-dev-table.js';
import { followedSeat } from './follow-seat.js';
import { pagePlayback } from './page-playback.js';
import { seatPage } from './seat-page.js';
import { STATE_VIEW, STATE_VIEW_PARAM } from './state-view.js';
import SteppedDevBar from './SteppedDevBar.vue';

const SOCKET = '/__boardsmith-stepped';
const TABLE_PAGE = '/index.html';

const style = document.createElement('style');
style.textContent = `${themeCSS}
body { margin: 0; background: var(--bsg-bg); color: var(--bsg-ink); display: grid; grid-template-rows: auto 1fr; height: 100vh; height: 100dvh; }
iframe { width: 100%; height: 100%; border: 0; display: block; }`;
document.head.append(style);

const barRoot = document.createElement('div');
const query = new URLSearchParams(location.search);
// An address with no seat follows whose turn it is; one that marks the tab against the bots comes back to playing them (#2205).
const AGAINST = 'against';
const BOTS = 'bots';
const asked = query.get('seat');
let seat = Number(asked ?? '1');
let mode: SeatMode = asked === null ? 'following' : query.get(AGAINST) === BOTS ? 'againstBots' : 'seated';
let stateView = query.get(STATE_VIEW_PARAM) === STATE_VIEW;
const tablePage = () => (stateView ? `${TABLE_PAGE}?${STATE_VIEW_PARAM}=${STATE_VIEW}` : TABLE_PAGE);
const frame = Object.assign(document.createElement('iframe'), { src: tablePage(), title: 'Table' });
document.body.append(barRoot, frame);

// The address keeps the seat a tab is stopped on and the state view, so a reload comes back to both.
function keepAddress(): void {
  const kept = new URLSearchParams();
  if (mode !== 'following') kept.set('seat', String(seat));
  if (mode === 'againstBots') kept.set(AGAINST, BOTS);
  if (stateView) kept.set(STATE_VIEW_PARAM, STATE_VIEW);
  const search = kept.toString();
  history.replaceState(null, '', search === '' ? location.pathname : `?${search}`);
}
let shown: Extract<ToPage, { type: 'table' }> | null = null;
// The frame's playback, which the host's bots and a following tab wait out.
const playback = pagePlayback();
// The host shows the table again for this page's own seat change or Debug panel, which says nothing new, so the bar keeps what it said.
let lookingElsewhere = false;
// This page's clock when the table came, which the frame needs to read the deadline on its own clock; kept when the frame is shown the table again.
let receivedAt = 0;
let frameReady = false;
// The seat colours the frame was last sent, as the Pub's host sends each seat's lobby choice.
let seatTheme = '';

// `failed` while the host's last word was that it could not show the table, which the notice says.
const bar = shallowReactive<{ table: Extract<ToPage, { type: 'table' }> | null; seat: number; following: boolean; stateView: boolean; notice: string; failed: boolean }>({ table: null, seat, following: mode === 'following', stateView, notice: '', failed: false });

const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${SOCKET}`);
const send = (message: object) => socket.send(JSON.stringify(message));
// The frame's requests the host has not answered yet, each answered unreachable if the socket closes first.
const unanswered = new Set<string>();
const unreachable = (requestId: string) => toFrame({ type: 'unreachable', requestId });
const { post: toFrame } = framePage(() => frame.contentWindow, location.origin, (message) => hearFrame(message));

// A table's events go to the frame with the showing they came in, or once its first load is done, never again with a view sent once more.
function showFrame(play?: { readonly events: readonly Json[]; readonly eventsId: number }): void {
  if (!frameReady || shown === null) return;
  const seatFrame = seatPage(shown, seat).frame;
  if (seatFrame === undefined) return;
  const { events: _events, ...rest } = seatFrame;
  toFrame({ type: 'game_state', ...rest, awaiting: shown.awaiting, timeLimit: shown.deadlineAt === null ? null : { deadlineAt: shown.deadlineAt, serverNow: shown.serverNow, receivedAt }, ...(play !== undefined && play.events.length > 0 ? play : {}) });
}

// The page applies a theme sent again without a reload, so a colour picked in the bar shows at once.
function showColours(): void {
  if (!frameReady || shown === null) return;
  const theme = Object.fromEntries(shown.seatColours.map(({ hex }, index) => [`--bsg-seat-${index + 1}`, hex]));
  if (JSON.stringify(theme) === seatTheme) return;
  seatTheme = JSON.stringify(theme);
  toFrame({ type: 'init', theme });
}

// The seats the table holds, and this page's seat among them or watching, as its frame shows it.
function showRoster(): void {
  if (!frameReady || shown === null) return;
  toFrame({ type: 'roster', viewer: seatPage(shown, seat).viewer, players: shown.players });
}

// Nothing a reloaded frame sent or was owed reaches the one that replaces it, and the reload adds no step for Back to undo under the bar.
function reloadFrame(): void {
  unanswered.clear();
  frameReady = false;
  answerPlayback(playback.reloaded());
  frame.contentWindow!.location.replace(tablePage());
}

const sendSeat = () => send({ type: 'seat', seat, mode });

// Whether the tab took another seat, which its frame has yet to show.
function takesSeat(next: number, nextMode: SeatMode): boolean {
  const before = { seat, mode };
  seat = next;
  mode = nextMode;
  keepAddress();
  bar.following = mode === 'following';
  if (next === before.seat && mode === before.mode) return false;
  bar.seat = seat;
  lookingElsewhere = true;
  sendSeat();
  return next !== before.seat;
}

function changeSeat(next: number, nextMode = mode): void {
  if (takesSeat(next, nextMode)) reloadFrame();
}

function toggleStateView(): void {
  stateView = !stateView;
  bar.stateView = stateView;
  keepAddress();
  reloadFrame();
}

// The newest table with events the frame plays back nothing of, which ends the host's wait for it and any before it.
function answerPlayback(eventsId: number | undefined): void {
  if (eventsId !== undefined) send({ type: 'playback', holding: false, eventsId });
}

// The page stays as the tab follows the turn, so a sound or an animation the board started for the move plays on (#2274).
function turnToFollowed(table: DevTableShown): void {
  if (mode !== 'following' || !takesSeat(followedSeat(table, seat), mode)) return;
  showRoster();
  showFrame();
}

function follow(): void {
  if (shown !== null && playback.playing === undefined) turnToFollowed(shown);
}

// A table game's host works out every seat, so only a world's is told which seats Debug shows.
function inspect(seats: readonly number[]): void {
  if (bar.table?.isWorld !== true) return;
  lookingElsewhere = true;
  send({ type: 'inspect', seats });
}

// Until the first table comes there is no seat to show, only what the bar may say.
createApp({
  render: () =>
    bar.table === null
      ? h('p', { role: 'status' }, bar.notice)
      : h(SteppedDevBar, {
          ...bar,
          table: bar.table,
          onSeat: (chosen: number) => changeSeat(chosen, bar.table?.hasBot === true ? 'againstBots' : 'seated'),
          onFollow: () => (mode === 'following' ? changeSeat(seat, 'againstBots') : changeSeat(followedSeat(bar.table!, seat), 'following')),
          onStateView: toggleStateView,
          onLeave: () => send({ type: 'leave', seat }),
          onRestart: () => send({ type: 'restart' }),
          onSave: () => send({ type: 'save' }),
          onExpire: (deadlineAt: number | null) => send({ type: 'expire', deadlineAt }),
          onWake: (at: number) => send({ type: 'wake', at }),
          onTravel: (to: number) => send({ type: 'travel', to }),
          onDeal: (deal: Deal) => send({ type: 'deal', ...deal }),
          onColour: (chosenSeat: number, colour: string) => send({ type: 'colour', seat: chosenSeat, colour }),
          onEdit: (data: Json) => send({ type: 'edit', data }),
          onInspect: inspect,
        }),
}).mount(barRoot);

// A tab on a seat the table does not have, from its address or after a deal with fewer seats, plays seat 1, and says so.
function seatProblem(table: DevTableShown, first: boolean): string | undefined {
  if (mode === 'following' || (Number.isInteger(seat) && seat >= 1 && seat <= table.seats)) return undefined;
  const missing = seat;
  if (first) {
    seat = 1;
    bar.seat = seat;
    keepAddress();
  } else changeSeat(1);
  return `There is no seat ${Number.isInteger(missing) ? missing : asked} at this table of ${table.seats}, so this tab plays seat 1.`;
}

// An answer owed to a frame since reloaded goes nowhere.
function answerFrame(message: Extract<ToPage, { type: 'answer' | 'unreachable' }>): void {
  if (!unanswered.delete(message.requestId)) return;
  if (message.type === 'answer') toFrame({ type: 'answer', requestId: message.requestId, result: message.result });
  else unreachable(message.requestId);
}

// The bar says what the table said, but keeps its notice through the table shown again for this page's own seat change or Debug panel.
function tell(message: Extract<ToPage, { type: 'table' }>, first: boolean): void {
  const echo = lookingElsewhere && !bar.failed;
  lookingElsewhere = false;
  bar.failed = false;
  const said = [seatProblem(message, first), message.notice].filter((told) => told !== undefined).join(' ');
  if (!(echo && said === '')) bar.notice = said;
}

// The seat is told once the first table has checked it against the seats there are, or chosen it from whose turn it is.
function takeSeat(message: Extract<ToPage, { type: 'table' }>): void {
  // A world awaits no seat in turn, so its tab stays on the seat in its address, or seat 1.
  if (message.isWorld) mode = 'seated';
  if (mode === 'following') seat = followedSeat(message, null);
  bar.seat = seat;
  bar.following = mode === 'following';
  sendSeat();
}

function showTable(message: Extract<ToPage, { type: 'table' }>, arrived: number): void {
  const first = shown === null;
  const dealtAgain = shown !== null && shown.deals !== message.deals;
  shown = message;
  receivedAt = arrived;
  bar.table = message;
  tell(message, first);
  if (first) takeSeat(message);
  // Before the setup's events are shown, so the board plays the deal of the seat the new game starts with, and no other.
  if (dealtAgain) turnToFollowed(message);
  showColours();
  showRoster();
  showFrame({ events: seatPage(message, seat).frame?.events ?? [], eventsId: message.eventsId });
  answerPlayback(playback.shown(message, seat, frameReady));
  follow();
}

socket.addEventListener('message', (event) => {
  const arrived = Date.now();
  const message = JSON.parse(String(event.data)) as ToPage;
  if (message.type === 'answer' || message.type === 'unreachable') answerFrame(message);
  else if (message.type === 'notice') {
    bar.notice = message.notice;
    bar.failed = true;
  }
  else showTable(message, arrived);
});
socket.addEventListener('close', () => {
  unanswered.forEach(unreachable);
  unanswered.clear();
  bar.notice = 'The dev host stopped. Run `boardsmith dev` again, then reload this page.';
});

function askTable({ requestId, viewer, op, payload }: Extract<FromPage, { type: 'request' }>): void {
  // Asked as the tab turned to another seat, by the page for the seat before.
  if (viewer !== seat) return;
  if (socket.readyState !== WebSocket.OPEN) return unreachable(requestId);
  unanswered.add(requestId);
  send({ type: 'request', requestId, seat, op, payload });
}

function frameLoaded(): void {
  frameReady = true;
  unanswered.clear();
  seatTheme = '';
  toFrame({ type: 'init' });
  showColours();
  // Dev draws no control of its own over the frame, so the shell keeps no corner for one.
  toFrame({ type: 'host_chrome', items: [] });
  showRoster();
  const missed = playback.loaded();
  if (playback.playing !== undefined && missed.length > 0) showFrame({ events: missed, eventsId: playback.playing });
  else {
    showFrame();
    // Before any table with events, the socket may still be connecting and the host awaits no answer.
    answerPlayback(playback.reloaded());
  }
  follow();
}

// The host's bots wait while the frame holds the page; a following tab waits until the last events have played.
function playbackChanged({ holding, playing, eventsId }: Extract<FromPage, { type: 'playback' }>): void {
  send({ type: 'playback', holding, eventsId });
  if (playing) return;
  const ended = playback.ended(eventsId);
  if (ended === undefined) return;
  if (ended !== eventsId) answerPlayback(ended);
  follow();
}

function hearFrame(message: FromPage): void {
  if (message.type === 'ready') return frameLoaded();
  // Until the frame loaded for this seat says it is ready, what comes is from the one it replaced, for the seat before.
  if (!frameReady) return;
  if (message.type === 'playback') playbackChanged(message);
  else if (message.type === 'request') askTable(message);
}
