// The dev host page for a boardsmith/stepped game: it frames the table page and speaks to it as the Pub's play page does.
import { themeCSS } from '../../ui/theme.js';
import type { ToPage } from '../commands/stepped-dev-host.js';
import type { DevTableShown } from './stepped-dev-table.js';
import { seatPage } from './seat-page.js';

const SOCKET = '/__boardsmith-stepped';
const TABLE_PAGE = '/index.html';

const style = document.createElement('style');
style.textContent = `${themeCSS}
body { margin: 0; font: 14px system-ui, sans-serif; background: var(--bsg-bg); color: var(--bsg-ink); display: grid; grid-template-rows: auto 1fr; height: 100vh; }
.bar { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; padding: 0.5rem; background: var(--bsg-surface-2); }
.notice { flex-basis: 100%; margin: 0; }
.notice:empty { display: none; }
.moves { display: flex; flex-wrap: wrap; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.moves button[aria-current='step'] { outline: 2px solid var(--bsg-accent); }
iframe { width: 100%; height: 100%; border: 0; }`;
document.head.append(style);

const bar = document.createElement('header');
bar.className = 'bar';
const seatPicker = document.createElement('select');
seatPicker.setAttribute('aria-label', 'Seat');
const restart = Object.assign(document.createElement('button'), { type: 'button', textContent: 'New game' });
const save = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Save as test' });
const leave = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Leave seat', hidden: true });
// The platform's clock runs out a time limit; dev's runs out only when this is pressed.
const expire = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Run out the timer', hidden: true });
const moves = Object.assign(document.createElement('ol'), { className: 'moves' });
moves.setAttribute('aria-label', 'Moves');
const notice = Object.assign(document.createElement('p'), { className: 'notice' });
notice.setAttribute('role', 'status');
bar.append(seatPicker, restart, save, leave, expire, moves, notice);
const frame = Object.assign(document.createElement('iframe'), { src: TABLE_PAGE, title: 'Table' });
document.body.append(bar, frame);

const asked = new URLSearchParams(location.search).get('seat');
let seat = Number(asked ?? '1');
let shown: Extract<ToPage, { type: 'table' }> | null = null;
// This page's clock when the table came, which the frame needs to read the deadline on its own clock; kept when the frame is shown the table again.
let receivedAt = 0;
let frameReady = false;
// The last table whose events this page's seat was sent, which the host waits to hear a playback answer for.
let lastEventsId: number | undefined;

const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${SOCKET}`);
const send = (message: object) => socket.send(JSON.stringify(message));
// The frame's requests the host has not answered yet, each answered server_unreachable if the socket closes first.
const unanswered = new Set<string>();
const unreachable = (requestId: string) => toFrame({ type: 'server_unreachable', requestId });
const toFrame = (message: object) => {
  frame.contentWindow?.postMessage({ source: 'shufflewick', ...message }, '*');
};

// A table's events go to the frame with the showing they came in, never again with a view sent once more.
function showFrame(fresh: boolean): void {
  if (!frameReady || shown === null) return;
  const seatFrame = seatPage(shown, seat).frame;
  if (seatFrame === undefined) return;
  const { events, ...rest } = seatFrame;
  toFrame({ type: 'game_state', ...rest, deadlineAt: shown.deadlineAt, serverNow: shown.serverNow, receivedAt, ...(fresh && events.length > 0 ? { events, eventsId: shown.eventsId } : {}) });
}

// The seats the table holds, and this page's seat among them or watching, as its frame shows it.
function showRoster(): void {
  if (!frameReady || shown === null) return;
  toFrame({ type: 'roster', viewer: seatPage(shown, seat).viewer, players: shown.players });
}

function moveButton(label: string, to: number, current: boolean): HTMLLIElement {
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
  if (current) button.setAttribute('aria-current', 'step');
  button.addEventListener('click', () => send({ type: 'travel', to }));
  const item = document.createElement('li');
  item.append(button);
  return item;
}

function showBar(table: DevTableShown): void {
  seatPicker.replaceChildren(...Array.from({ length: table.seats }, (_, i) => new Option(`Seat ${i + 1}`, String(i + 1), false, i + 1 === seat)));
  moves.replaceChildren(
    moveButton('Start', 0, table.at === 0),
    ...table.moves.map((step, i) => moveButton(`${i + 1}. ${stepLabel(step)}`, i + 1, table.at === i + 1)),
  );
  leave.hidden = !table.isWorld;
  expire.hidden = table.timer === null;
  if (table.timer !== null) expire.title = `The time limit is ${table.timer.seconds} seconds; when it runs out the platform makes ${table.timer.idle} for each seat it is offered and available to.`;
}

function stepLabel(step: DevTableShown['moves'][number]): string {
  if ('wake' in step) return `The clock: ${step.move} ${JSON.stringify(step.args)}`;
  if ('work' in step) return `The platform: ${step.work}`;
  if ('expire' in step) return `Seat ${step.expire}'s time ran out`;
  if ('presence' in step) return `Seat ${step.seat} ${step.presence === 'arrive' ? 'arrives' : step.presence === 'depart' ? 'departs' : 'leaves'}`;
  return `Seat ${step.seat}: ${step.move} ${JSON.stringify(step.picks)}`;
}

seatPicker.addEventListener('change', () => {
  seat = Number(seatPicker.value);
  history.replaceState(null, '', `?seat=${seat}`);
  send({ type: 'seat', seat });
  unanswered.clear();
  frameReady = false;
  frame.src = TABLE_PAGE;
});
leave.addEventListener('click', () => send({ type: 'leave', seat }));
restart.addEventListener('click', () => send({ type: 'restart' }));
save.addEventListener('click', () => send({ type: 'save' }));
expire.addEventListener('click', () => send({ type: 'expire' }));

// An address naming no seat at the table plays seat 1, and says so.
function seatProblem(table: DevTableShown): string | undefined {
  if (Number.isInteger(seat) && seat >= 1 && seat <= table.seats) return undefined;
  seat = 1;
  history.replaceState(null, '', '?seat=1');
  return `There is no seat ${asked} at this table of ${table.seats}, so this tab plays seat 1.`;
}

// An answer owed to a frame since reloaded goes nowhere.
function answerFrame(message: Extract<ToPage, { type: 'answer' | 'unreachable' }>): void {
  if (!unanswered.delete(message.requestId)) return;
  if (message.type === 'answer') toFrame({ type: 'server_response', requestId: message.requestId, result: message.result });
  else unreachable(message.requestId);
}

socket.addEventListener('message', (event) => {
  const arrived = Date.now();
  const message = JSON.parse(String(event.data)) as ToPage;
  if (message.type === 'answer' || message.type === 'unreachable') return answerFrame(message);
  if (message.type === 'notice') {
    notice.textContent = message.notice;
    return;
  }
  // The seat is told once the first table has checked it against the seats there are.
  const first = shown === null;
  shown = message;
  receivedAt = arrived;
  notice.textContent = [seatProblem(message), message.notice].filter((said) => said !== undefined).join(' ');
  if (first) send({ type: 'seat', seat });
  showBar(message);
  showRoster();
  showFrame(true);
  if ((seatPage(message, seat).frame?.events.length ?? 0) > 0) {
    lastEventsId = message.eventsId;
    // A frame still loading plays nothing back, so the host's bots need not wait for it.
    if (!frameReady) send({ type: 'playback', holding: false, eventsId: lastEventsId });
  }
});
socket.addEventListener('close', () => {
  unanswered.forEach(unreachable);
  unanswered.clear();
  notice.textContent = 'The dev host stopped. Run `boardsmith dev` again, then reload this page.';
});

function askTable(requestId: string, op: unknown, payload: unknown): void {
  if (socket.readyState !== WebSocket.OPEN) return unreachable(requestId);
  unanswered.add(requestId);
  send({ type: 'request', requestId, seat, op, payload });
}

function frameLoaded(): void {
  frameReady = true;
  unanswered.clear();
  toFrame({ type: 'init' });
  // Dev draws no control of its own over the frame, so the shell keeps no corner for one.
  toFrame({ type: 'host_chrome', items: [] });
  showRoster();
  showFrame(false);
  // A fresh frame holds nothing, whatever the one before it held.
  send({ type: 'playback', holding: false, eventsId: lastEventsId });
}

window.addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow) return;
  const data = event.data as { source?: unknown; type?: unknown; requestId?: string; op?: string; payload?: unknown; holding?: unknown; eventsId?: number };
  if (data?.source !== 'shufflewick-game') return;
  if (data.type === 'game_ready') return frameLoaded();
  // Until the frame loaded for this seat says it is ready, what comes is from the one it replaced, for the seat before.
  if (!frameReady) return;
  if (data.type === 'playback') {
    send({ type: 'playback', holding: data.holding === true, eventsId: data.eventsId });
  } else if (data.type === 'server_request' && typeof data.requestId === 'string') {
    askTable(data.requestId, data.op, data.payload);
  }
});
