import { createApp, shallowRef, type Component } from 'vue';
import { applyTheme } from '../../ui/theme.js';
import TablePage from './TablePage.vue';
import type { GameRules } from '../moves.js';
import { createSeat, type Answer, type Seat, type TableLink, type TableView } from './seat.js';

const HOST = 'shufflewick';
const PAGE = 'shufflewick-game';

type Picks = Readonly<Record<string, unknown>>;

/** What a table page tells the host page that frames it. */
export type FramePageMessage =
  | { readonly source: typeof PAGE; readonly type: 'game_ready' }
  | { readonly source: typeof PAGE; readonly type: 'server_request'; readonly requestId: string; readonly op: 'nextPick'; readonly payload: { readonly move: string; readonly picks: Picks } }
  | { readonly source: typeof PAGE; readonly type: 'server_request'; readonly requestId: string; readonly op: 'play'; readonly payload: { readonly move: string; readonly picks: Picks; readonly step: number } }
  | { readonly source: typeof PAGE; readonly type: 'server_request'; readonly requestId: string; readonly op: 'undo'; readonly payload: { readonly step: number } };

/** What the host page sends the table page it frames. The page checks each one, since any frame can post. */
export type FrameHostMessage =
  | { readonly source: typeof HOST; readonly type: 'init'; readonly seat: number; readonly theme?: Record<string, string>; readonly scheme?: 'light' | 'dark' | 'auto' }
  | {
      readonly source: typeof HOST;
      readonly type: 'game_state';
      /** The seat's whole view, never a diff. */
      readonly view: TableView;
      /** The whole message log this seat may read. */
      readonly log?: readonly string[];
      readonly isComplete: boolean;
      readonly winners: readonly number[];
    }
  | { readonly source: typeof HOST; readonly type: 'server_response'; readonly requestId: string; readonly result: Answer<{ readonly next?: unknown }> };

/** How a game ended, as the page shows it. */
export interface Ending {
  readonly winners: readonly number[];
}

/** One seat's page, talking to its table over the messages of the frame that holds it. */
export interface Frame {
  readonly seat: Seat<GameRules<unknown>>;
  readonly log: readonly string[];
  readonly ending: Ending | null;
  /** Take a message the host page posted; anything else is ignored. */
  receive(message: unknown): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// A finished game takes no more moves, so every seat watches it.
const viewOf = ({ view, isComplete }: Extract<FrameHostMessage, { type: 'game_state' }>): TableView => (isComplete ? { data: view.data, derived: view.derived } : view);

/** A seat whose table is the host page, reached by posting it messages. */
export function connectFrame(post: (message: FramePageMessage) => void): Frame {
  const waiting = new Map<string, (answer: Answer<{ readonly next?: unknown }>) => void>();
  let sent = 0;
  const ask = (request: Omit<Extract<FramePageMessage, { type: 'server_request' }>, 'source' | 'type' | 'requestId'>) =>
    new Promise<Answer<{ readonly next?: unknown }>>((resolve) => {
      sent += 1;
      const requestId = `r${sent}`;
      waiting.set(requestId, resolve);
      post({ source: PAGE, type: 'server_request', requestId, ...request } as FramePageMessage);
    });
  const link: TableLink = {
    nextPick: (partial) => ask({ op: 'nextPick', payload: partial }) as ReturnType<TableLink['nextPick']>,
    play: (submission) => ask({ op: 'play', payload: submission }),
    undo: (request) => ask({ op: 'undo', payload: request }),
  };
  const seat = createSeat<GameRules<unknown>>(link);
  const log = shallowRef<readonly string[]>([]);
  const ending = shallowRef<Ending | null>(null);

  const receive = (message: unknown): void => {
    if (!isRecord(message) || message.source !== HOST) return;
    const data = message as FrameHostMessage;
    if (data.type === 'server_response') {
      const answered = waiting.get(data.requestId);
      waiting.delete(data.requestId);
      answered?.(data.result);
    } else if (data.type === 'game_state') {
      log.value = data.log ?? [];
      ending.value = data.isComplete ? { winners: data.winners } : null;
      void seat.show(viewOf(data));
    } else if (data.type === 'init') {
      applyTheme(data.theme, { scheme: data.scheme });
    }
  };

  return {
    seat,
    get log() {
      return log.value;
    },
    get ending() {
      return ending.value;
    },
    receive,
  };
}

/** Mount a table page in the frame a host page holds: the game's board, if it has one, with the action panel and the message log. */
export function mountTable(target: string | Element, options: { readonly board?: Component } = {}): void {
  applyTheme();
  const host = window.parent;
  const frame = connectFrame((message) => host.postMessage(message, '*'));
  window.addEventListener('message', (event) => {
    if (event.source === host) frame.receive(event.data);
  });
  createApp(TablePage, { frame, board: options.board }).mount(target);
  host.postMessage({ source: PAGE, type: 'game_ready' } satisfies FramePageMessage, '*');
}
