import type { FromHost, FromPage, SoloRun } from '../../ui/host/format.js';
import { joinHost, randomText, type Host } from '../../ui/host/join.js';
import { SOLO_SEAT } from '../solo.js';
import { mountPage, type PageOptions } from './frame.js';
import { soloBroke, type FromSolo, type ToSolo } from './solo-worker.js';

// A browser Worker is one.
export interface SoloWorker {
  postMessage(message: ToSolo): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<FromSolo>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

type Request = Extract<FromPage, { type: 'request' }>;
type Shown = Extract<FromSolo, { type: 'shown' }>;

// The table page on a run of its own in place of a host's table. The host starts the run and keeps it, since a page in a frame may have no storage, and a worker plays it, so the page still answers while a bot searches.
export function mountSolo(target: string | Element, { seats, ...options }: PageOptions & { readonly seats: number }, startWorker: () => SoloWorker): void {
  let host: Host | null = null;
  let worker: SoloWorker | null = null;
  // The position shown, how many entries of its run the host has, and whether the page holds the bots while it plays the last move back.
  let position = 0;
  let kept = 0;
  let holding = false;
  let taking = false;
  const asked = new Set<string>();

  const goOn = (): void => {
    if (!holding && !taking) worker?.postMessage({ type: 'next', position });
  };
  const ask = ({ type: _type, ...request }: Request): void => {
    if (worker === null) return frame.receive({ type: 'unreachable', requestId: request.requestId });
    asked.add(request.requestId);
    worker.postMessage({ type: 'request', ...request });
  };
  const frame = mountPage(target, options, (message) => {
    if (message.type === 'request') ask(message);
    else if (message.type === 'playback') {
      holding = message.holding;
      goOn();
    } else host?.post(message);
  });

  const show = ({ position: at, shown, events, deadlineAt, run }: Shown): void => {
    position = at;
    const now = Date.now();
    // The host has the run before the page shows the move, so a page left while it plays back loses nothing.
    if (run.moves.length > kept) host?.post({ type: 'solo_progress', ...run });
    kept = run.moves.length;
    if (shown.ending !== null) host?.post({ type: 'solo_over', ending: shown.ending, ...run });
    taking = true;
    try {
      frame.receive({ type: 'game_state', ...shown, timeLimit: deadlineAt === null ? null : { deadlineAt, serverNow: now, receivedAt: now }, ...(events.length > 0 && { events, eventsId: at }) });
    } finally {
      // A board that throws at an event stops no bot, as at a table.
      taking = false;
      goOn();
    }
  };

  const failed = (reason: string): void => {
    worker?.terminate();
    worker = null;
    for (const requestId of asked) frame.receive({ type: 'unreachable', requestId });
    asked.clear();
    host?.post({ type: 'solo_failed', reason });
  };

  const heard = (message: FromSolo): void => {
    if (message.type === 'shown') return show(message);
    if (message.type === 'broke') return failed(message.reason);
    asked.delete(message.requestId);
    frame.receive(message);
  };

  // A host may answer each `ready` it hears, so only a run that failed makes way for another.
  const start = ({ seed = randomText(), moves = [] }: Partial<SoloRun>): void => {
    if (worker !== null) return;
    kept = moves.length;
    holding = false;
    const started = startWorker();
    worker = started;
    // What a worker sent before it was ended may still arrive.
    started.addEventListener('message', ({ data }) => started === worker && heard(data));
    started.addEventListener('error', (event) => started === worker && failed(soloBroke(event.message || 'its rules could not be loaded.')));
    started.postMessage({ type: 'start', seed, moves });
  };

  const fromHost = (message: FromHost): void => {
    if (message.type === 'solo_start') start(message);
    else if (message.type === 'init' || message.type === 'safe_area' || message.type === 'host_chrome') frame.receive(message);
  };

  frame.receive({ type: 'roster', viewer: SOLO_SEAT, players: Array.from({ length: seats }, (_, index) => ({ seat: index + 1, name: index + 1 === SOLO_SEAT ? `Seat ${SOLO_SEAT}` : `Seat ${index + 1} (bot)` })) });
  host = joinHost(fromHost, (type, reason) => {
    if (type === 'solo_start' && worker === null) failed(`This run cannot be resumed: the saved copy of it cannot be read. Start a new run. (${reason})`);
  });
}
