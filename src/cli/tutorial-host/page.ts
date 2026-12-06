import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TableHostMessage, type TablePageMessage } from '../../ui/tableProtocol.js';
import type { TutorialWorkerMessage } from './worker.js';

const HEARTBEAT_MS = 3000;

// The tutorial page stands where a host's page stands: it frames the game's own page and runs the rules in a worker on this origin.
const game = document.createElement('iframe');
game.src = './index.html';
game.title = document.title;
document.body.append(game);

const worker = new Worker('./tutorial-worker.js');
const framed = window.parent !== window;

function toGame(message: TableHostMessage): void {
  game.contentWindow?.postMessage(message, window.location.origin);
}

function fail(message: string): void {
  worker.terminate();
  const notice = document.createElement('p');
  notice.setAttribute('role', 'alert');
  notice.textContent = message;
  document.body.replaceChildren(notice);
}

worker.onmessage = ({ data }: MessageEvent<TutorialWorkerMessage>) => {
  if (data.type === 'tutorial-failed') fail(data.message);
  else toGame(data);
};
worker.onerror = (event) => fail(`The tutorial stopped: ${event.message}`);

function fromGame(message: TablePageMessage): void {
  worker.postMessage(message);
  if (message.type === 'game_ready') toGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' });
  // The page that framed this one learns when the game loaded and when its end was shown, as from any table page.
  if (framed && (message.type === 'game_ready' || message.type === 'game_over_shown')) window.parent.postMessage(message, '*');
}

type Posted = { source?: unknown; type?: unknown } | null;

function isFromGame(event: MessageEvent<Posted>): boolean {
  return event.source === game.contentWindow && event.origin === window.location.origin && event.data?.source === TABLE_PAGE_SOURCE;
}

function isHostSafeArea(event: MessageEvent<Posted>): boolean {
  return framed && event.source === window.parent && event.data?.source === TABLE_HOST_SOURCE && event.data.type === 'safe_area';
}

window.addEventListener('message', (event: MessageEvent<Posted>) => {
  if (isFromGame(event)) fromGame(event.data as TablePageMessage);
  else if (isHostSafeArea(event)) toGame(event.data as TableHostMessage);
});

setInterval(() => toGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' }), HEARTBEAT_MS);
