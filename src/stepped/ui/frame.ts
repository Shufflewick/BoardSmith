import { computed, createApp, shallowRef, watch, type Component } from 'vue';
import { applyTheme } from '../../ui/theme.js';
import { applySafeAreaInsets } from '../../ui/safe-area.js';
import { readHostChrome, type HostAction, type HostChrome } from '../../ui/hostChrome.js';
import type { ActionPanelSeed } from '../../ui/composables/actionPanel.js';
import TablePage from './TablePage.vue';
import { readInit, type HostSettings } from './host-init.js';
import { readRoster, type Roster } from './roster.js';
import type { GameRules } from '../moves.js';
import type { Json } from '../state.js';
import { createSeat, type Answer, type PanelLabels, type Seat, type TableLink, type TableView } from './seat.js';

const HOST = 'shufflewick';
const PAGE = 'shufflewick-game';

type Picks = Readonly<Record<string, unknown>>;

/** What a table page tells the host page that frames it. Its game_ready says it draws the host's bar, so the host can drop its own, and that it sends playback and game_over_shown, so the host may wait for them. */
export type FramePageMessage =
  | { readonly source: typeof PAGE; readonly type: 'game_ready'; readonly hostBar: true; readonly playback: true; readonly revealsGameOver: true }
  // Sent once the page shows the game's result, after any playback of the moves that led to it.
  | { readonly source: typeof PAGE; readonly type: 'game_over_shown' }
  | HostActionMessage
  // Sent after every game_state with events and whenever it changes, naming the last eventsId the page was sent: a host holds its bots while a seat's page holds every move, and its own result while any playback runs.
  | { readonly source: typeof PAGE; readonly type: 'playback'; readonly holding: boolean; readonly playing: boolean; readonly eventsId?: number }
  | { readonly source: typeof PAGE; readonly type: 'server_request'; readonly requestId: string; readonly op: 'nextPick'; readonly payload: { readonly move: string; readonly picks: Picks } }
  | { readonly source: typeof PAGE; readonly type: 'server_request'; readonly requestId: string; readonly op: 'play'; readonly payload: { readonly move: string; readonly picks: Picks; readonly step: number } }
  | { readonly source: typeof PAGE; readonly type: 'server_request'; readonly requestId: string; readonly op: 'undo'; readonly payload: { readonly step: number } };

/** One of the host's bar items, picked. The page names the action and the host decides what it does. */
export type HostActionMessage = { readonly source: typeof PAGE; readonly type: 'host_action'; readonly action: HostAction };

/** What the host page sends the table page it frames. The page checks each one, since any frame can post. */
export type FrameHostMessage =
  | ({ readonly source: typeof HOST; readonly type: 'init' } & HostSettings)
  // Sent after init and again whenever the seats or the viewer change.
  | ({ readonly source: typeof HOST; readonly type: 'roster' } & Roster)
  | {
      readonly source: typeof HOST;
      readonly type: 'game_state';
      /** The seat's whole view, never a diff. */
      readonly view: TableView;
      /** The whole message log this seat may read. */
      readonly log?: readonly string[];
      /** The events the move that led to this view emitted to this seat; sent once, never with a view sent again. */
      readonly events?: readonly Json[];
      /** The host's name for these events, which the page's playback messages give back so the host can tell an answer to them from an older one. */
      readonly eventsId?: number;
      readonly isComplete: boolean;
      readonly winners: readonly number[];
      /** When the time limit running now runs out, on the host's clock; null or absent when none runs. */
      readonly deadlineAt?: number | null;
      /** The host's clock when it sent this state, which a deadline needs. */
      readonly serverNow?: number;
      /** The host page's clock when this state reached it, kept when it posts the state again, which a deadline needs. */
      readonly receivedAt?: number;
    }
  | { readonly source: typeof HOST; readonly type: 'server_response'; readonly requestId: string; readonly result: Answer<{ readonly next?: unknown }> }
  // The host could not reach the table, so it cannot say whether the request got there; never a refusal by the rules.
  | { readonly source: typeof HOST; readonly type: 'server_unreachable'; readonly requestId: string }
  | ({ readonly source: typeof HOST; readonly type: 'host_chrome' } & HostChrome)
  | { readonly source: typeof HOST; readonly type: 'safe_area'; readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };

/** How a game ended, as the page shows it once the board has played back the moves that led to it. */
export interface Ending {
  readonly winners: readonly number[];
}

/** One seat's page, talking to its table over the messages of the frame that holds it. */
export interface Frame {
  readonly seat: Seat<GameRules<unknown>>;
  readonly log: readonly string[];
  readonly ending: Ending | null;
  readonly hostBar: HostBarState;
  /** The host's last valid roster; null until it sends one. */
  readonly roster: Roster | null;
  /** The roster the view the seat shows was sent under: its viewer, and the seats it can hold. Null until the host sends a roster. */
  readonly viewRoster: Roster | null;
  /** The host's setting for whether the Action Panel starts open; null when it sends none. */
  readonly actionPanelSeed: ActionPanelSeed | null;
  /** The game's first-turn tip while it shows: to a seated player who has neither dismissed it nor made a move in any game of this game, unless the host's init turned it off. */
  readonly firstTurnTip: string | null;
  dismissFirstTurnTip(): void;
  /** Take a message the host page posted; anything else is ignored. */
  receive(message: unknown): void;
}

/** The bar the host offers a page it frames: null until the host sends one. */
export interface HostBarState {
  readonly chrome: HostChrome | null;
  /** Take the host's host_chrome message; a malformed one is logged and the bar kept. */
  take(message: object): void;
  choose(action: HostAction): void;
}

export function joinHostBar(post: (message: HostActionMessage) => void): HostBarState {
  const chrome = shallowRef<HostChrome | null>(null);
  return {
    get chrome() {
      return chrome.value;
    },
    take(message) {
      const read = readHostChrome(message);
      if (typeof read === 'string') console.error(read);
      else chrome.value = read;
    },
    choose: (action) => post({ source: PAGE, type: 'host_action', action }),
  };
}

/** boardsmith.json's one-sentence tip for a player's first game, and the game it is remembered for once seen. */
export interface FirstTurnTip {
  readonly text: string;
  readonly game: string;
}

// Storage can be blocked (private browsing, a sandboxed frame): the tip then shows again in each game.
function tipSeen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}
function rememberTipSeen(key: string): void {
  try {
    localStorage.setItem(key, 'seen');
  } catch {
    // Blocked storage: the tip stays gone for this page.
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

type GameState = Extract<FrameHostMessage, { type: 'game_state' }>;

// The host's deadline moved onto this page's clock by how far the host's clock was ahead when the state arrived.
function deadlineOf({ deadlineAt, serverNow, receivedAt }: GameState): number | null {
  if (typeof deadlineAt !== 'number') return null;
  if (typeof serverNow === 'number' && typeof receivedAt === 'number') return deadlineAt - (serverNow - receivedAt);
  console.error('The host sent a time limit without serverNow and receivedAt, so the page cannot tell when it runs out and shows no deadline. Send both with every game_state that has a deadlineAt.');
  return null;
}

// A finished game takes no more moves, so every seat watches it.
const viewOf = (state: GameState): TableView => (state.isComplete ? { data: state.view.data, derived: state.view.derived } : { ...state.view, deadline: deadlineOf(state) });

/** A seat whose table is the host page, reached by posting it messages. */
export function connectFrame(post: (message: FramePageMessage) => void, tip?: FirstTurnTip): Frame {
  const waiting = new Map<string, { readonly resolve: (answer: Answer<{ readonly next?: unknown }>) => void; readonly reject: (lost: Error) => void }>();
  // Each page's own, so an answer the host still owes a page loaded before this one settles none of this page's requests; randomUUID is missing over plain HTTP.
  const pageId = Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) => part.toString(36)).join('');
  let sent = 0;
  const ask = (request: Omit<Extract<FramePageMessage, { type: 'server_request' }>, 'source' | 'type' | 'requestId'>) =>
    new Promise<Answer<{ readonly next?: unknown }>>((resolve, reject) => {
      sent += 1;
      const requestId = `${pageId}-r${sent}`;
      waiting.set(requestId, { resolve, reject });
      post({ source: PAGE, type: 'server_request', requestId, ...request } as FramePageMessage);
    });
  const link: TableLink = {
    nextPick: (partial) => ask({ op: 'nextPick', payload: partial }) as ReturnType<TableLink['nextPick']>,
    play: (submission) => {
      // Read before asking: a host sends the view a move leads to, which may end the game and hide the tip, before its answer; a lost answer may hide a move the table took.
      const tipShown = shownTip.value !== null;
      const answer = ask({ op: 'play', payload: submission });
      if (tipShown) void answer.then((taken) => taken.ok && dismissTip(), dismissTip);
      return answer;
    },
    undo: (request) => ask({ op: 'undo', payload: request }),
  };
  const seat = createSeat<GameRules<unknown>>(link);
  const log = shallowRef<readonly string[]>([]);
  const ending = shallowRef<Ending | null>(null);
  const hostBar = joinHostBar(post);
  const roster = shallowRef<Roster | null>(null);
  const viewRoster = shallowRef<Roster | null>(null);
  const actionPanelSeed = shallowRef<ActionPanelSeed | null>(null);
  let eventsId: number | undefined;
  // A hold that leaves the players moves leaves the bots theirs too.
  const playback = (): 'none' | 'open' | 'all' => (seat.holding === null ? 'none' : seat.holding.open.length === 0 ? 'all' : 'open');
  const tellPlayback = () => post({ source: PAGE, type: 'playback', holding: playback() === 'all', playing: playback() !== 'none', ...(eventsId === undefined ? {} : { eventsId }) });
  watch(playback, tellPlayback, { flush: 'sync' });
  // The log as it was when a playback began, so it does not tell what the board has yet to show.
  const heldLog = shallowRef<readonly string[] | null>(null);
  watch(() => seat.holding !== null, (held) => (heldLog.value = held ? log.value : null), { flush: 'sync' });
  const shownEnding = computed(() => (seat.holding === null ? ending.value : null));
  // Keyed by the wording too, so a reworded tip is news to every player.
  const tipKey = `boardsmith-first-turn-tip:${tip?.game}:${tip?.text}`;
  const tipGone = shallowRef(tip === undefined || tipSeen(tipKey));
  const tipOff = shallowRef(false);
  const shownTip = computed(() => {
    const viewer = roster.value?.viewer;
    return tip === undefined || tipGone.value || tipOff.value || viewer === undefined || viewer === 'spectator' || shownEnding.value !== null ? null : tip.text;
  });
  const dismissTip = () => {
    tipGone.value = true;
    rememberTipSeen(tipKey);
  };
  watch(shownEnding, (shown, before) => {
    if (shown !== null && before === null) post({ source: PAGE, type: 'game_over_shown' });
  });

  const settled = (requestId: string) => {
    const asked = waiting.get(requestId);
    waiting.delete(requestId);
    return asked;
  };

  const handlers: { readonly [Type in FrameHostMessage['type']]: (message: Extract<FrameHostMessage, { type: Type }>) => void } = {
    server_response: ({ requestId, result }) => settled(requestId)?.resolve(result),
    server_unreachable: ({ requestId }) => settled(requestId)?.reject(new Error(`The host could not reach the table for request ${requestId}.`)),
    game_state: (state) => {
      ending.value = state.isComplete ? { winners: state.winners } : null;
      viewRoster.value = roster.value;
      const held = playback();
      if (typeof state.eventsId === 'number') eventsId = state.eventsId;
      try {
        void seat.show(viewOf(state), state.events);
      } finally {
        // Set after the events, whose playback keeps the log from before them.
        log.value = state.log ?? [];
        // The host waits to hear whether a view's events started a playback before its bots move; a playback started here was told as it began.
        if ((state.events?.length ?? 0) > 0 && playback() === held) tellPlayback();
      }
    },
    init: (message) => {
      const read = readInit(message);
      if (typeof read === 'string') return console.error(read);
      applyTheme(read.theme, { scheme: read.scheme });
      if (read.actionPanel !== undefined) actionPanelSeed.value = read.actionPanel;
      if (read.firstTurnTip !== undefined) tipOff.value = !read.firstTurnTip;
    },
    roster: (message) => {
      const read = readRoster(message);
      if (typeof read === 'string') return console.error(read);
      // The page opens for its first viewer, so any view it already has is theirs.
      if (roster.value === null) viewRoster.value = read;
      else if (read.viewer !== roster.value.viewer) {
        seat.cancel();
        // The log held for a playback is the viewer before's.
        heldLog.value = null;
      }
      roster.value = read;
    },
    host_chrome: (chrome) => hostBar.take(chrome),
    safe_area: (insets) => applySafeAreaInsets(insets),
  };

  const receive = (message: unknown): void => {
    if (!isRecord(message) || message.source !== HOST) return;
    const data = message as FrameHostMessage;
    if (Object.hasOwn(handlers, data.type)) (handlers[data.type] as (message: FrameHostMessage) => void)(data);
  };

  return {
    seat,
    get log() {
      return heldLog.value ?? log.value;
    },
    get ending() {
      return shownEnding.value;
    },
    hostBar,
    get roster() {
      return roster.value;
    },
    get viewRoster() {
      return viewRoster.value;
    },
    get actionPanelSeed() {
      return actionPanelSeed.value;
    },
    get firstTurnTip() {
      return shownTip.value;
    },
    dismissFirstTurnTip: dismissTip,
    receive,
  };
}

type Module = { readonly default?: unknown };

// The labels module's Labels, checked, since a word the panel does not know, or one that is not a function, would be silently left out.
function labelsOf(labels: Module | undefined): PanelLabels | undefined {
  if (labels === undefined) return undefined;
  const words = labels.default;
  if (typeof words !== 'object' || words === null) {
    throw new Error('src/ui/labels.ts must default-export how the Action Panel words the game, such as `const labels: Labels<typeof game> = { move, prompt, option }; export default labels;`.');
  }
  for (const [name, word] of Object.entries(words)) {
    if (!WORDED.includes(name) || (word !== undefined && typeof word !== 'function')) {
      throw new Error(`src/ui/labels.ts has ${name} as a ${typeof word}, but the Action Panel words only move, prompt and option, each with a function.`);
    }
  }
  return words as PanelLabels;
}

const WORDED: readonly string[] = ['move', 'prompt', 'option'] satisfies readonly (keyof PanelLabels)[];

// The coverage module's move names, checked, since a board it misdescribes would strand a player with the panel closed.
function coverageOf(coverage: Module | undefined, board: Component | undefined): readonly string[] | undefined {
  if (coverage === undefined) return undefined;
  const moves = coverage.default;
  if (!(Array.isArray(moves) && moves.every((move) => typeof move === 'string'))) {
    throw new Error(
      "src/ui/coverage.ts must default-export the names of the moves the board makes from start to finish, such as `const coverage: BoardCoverage<typeof game> = ['play']; export default coverage;`.",
    );
  }
  if (board === undefined) throw new Error('src/ui/coverage.ts names the moves src/ui/Board.vue makes, but the game has no src/ui/Board.vue. Add the board, or delete src/ui/coverage.ts.');
  return moves;
}

/** Mount a table page in the frame a host page holds: the game's board, if it has one, in BoardSmith's shell with the Action Panel, the players and the message log, wording moves, prompts and options as the game's labels module says and keeping the panel open for any move its coverage module does not name. */
export function mountTable(
  target: string | Element,
  options: { readonly board?: Component; readonly labels?: Module; readonly coverage?: Module; readonly playerStats?: Component; readonly firstTurnTip?: FirstTurnTip } = {},
): void {
  const labels = labelsOf(options.labels);
  const coverage = coverageOf(options.coverage, options.board);
  applyTheme();
  const host = window.parent;
  const frame = connectFrame((message) => {
    host.postMessage(message, '*');
  }, options.firstTurnTip);
  window.addEventListener('message', (event) => {
    if (event.source === host) frame.receive(event.data);
  });
  createApp(TablePage, { frame, board: options.board, labels, coverage, playerStats: options.playerStats }).mount(target);
  host.postMessage({ source: PAGE, type: 'game_ready', hostBar: true, playback: true, revealsGameOver: true } satisfies FramePageMessage, '*');
}
