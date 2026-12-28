import { computed, createApp, shallowRef, watch, type Component } from 'vue';
import { applyTheme } from '../../ui/theme.js';
import { applySafeAreaInsets } from '../../ui/safe-area.js';
import { readHostChrome, type HostAction, type HostChrome } from '../../ui/hostChrome.js';
import type { ActionPanelSeed } from '../../ui/composables/actionPanel.js';
import type { PlayerPreferences } from '../../ui/player-preferences.js';
import TablePage from './TablePage.vue';
import { readInit } from './host-init.js';
import { readRoster } from './roster.js';
import type { Answer, FrameHostMessage, FramePageMessage, HostActionMessage, Roster, TableView } from '../frame-messages.js';
import type { GameRules } from '../moves.js';
import { createSeat, type PanelLabels, type Seat, type TableLink } from './seat.js';

const HOST = 'shufflewick';
const PAGE = 'shufflewick-game';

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
  /** The seats the host says the table waits on: as they were before a playback while it runs, and none when it sends no list. */
  readonly awaiting: readonly number[];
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

// The host's list of seats waited on, or none, saying why, when it is not one.
function awaitingOf({ awaiting }: GameState): readonly number[] {
  if (awaiting === undefined) return [];
  if (Array.isArray(awaiting) && awaiting.every((seat) => Number.isInteger(seat) && seat >= 1)) return awaiting;
  console.error('The host sent a game_state whose awaiting is not a list of seats, so the page marks no one as waited on. awaiting must list the seat numbers, each 1 or more, that the table waits on.');
  return [];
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
  const awaiting = shallowRef<readonly number[]>([]);
  let eventsId: number | undefined;
  // A hold that leaves the players moves leaves the bots theirs too.
  const playback = (): 'none' | 'open' | 'all' => (seat.holding === null ? 'none' : seat.holding.open.length === 0 ? 'all' : 'open');
  const tellPlayback = () => post({ source: PAGE, type: 'playback', holding: playback() === 'all', playing: playback() !== 'none', ...(eventsId === undefined ? {} : { eventsId }) });
  watch(playback, tellPlayback, { flush: 'sync' });
  // The log as it was when a playback began, so it does not tell what the board has yet to show.
  const heldLog = shallowRef<readonly string[] | null>(null);
  const heldAwaiting = shallowRef<readonly number[] | null>(null);
  watch(() => seat.holding !== null, (held) => {
    heldLog.value = held ? log.value : null;
    heldAwaiting.value = held ? awaiting.value : null;
  }, { flush: 'sync' });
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
        // Set after the events, whose playback keeps the log and the seats waited on from before them.
        log.value = state.log ?? [];
        awaiting.value = awaitingOf(state);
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
    get awaiting() {
      return heldAwaiting.value ?? awaiting.value;
    },
    dismissFirstTurnTip: dismissTip,
    receive,
  };
}

type Module = { readonly default?: unknown };

// The labels module's Labels, checked, since a word the panel does not know, or one of the wrong kind, would be silently left out.
function labelsOf(labels: Module | undefined): PanelLabels | undefined {
  if (labels === undefined) return undefined;
  const words = labels.default;
  if (typeof words !== 'object' || words === null) {
    throw new Error('src/ui/labels.ts must default-export how the Action Panel words the game, such as `const labels: Labels<typeof game> = { move, prompt, option }; export default labels;`.');
  }
  for (const [name, word] of Object.entries(words)) {
    if (!fits(name, word)) {
      throw new Error(
        `src/ui/labels.ts has ${name} as ${kindOf(word)}, but the Action Panel takes only move, prompt and option, each a function, and destructive, a list of move names.`,
      );
    }
  }
  return words as PanelLabels;
}

function fits(name: string, word: unknown): boolean {
  if (name === 'destructive') return word === undefined || (Array.isArray(word) && word.every((move) => typeof move === 'string'));
  return WORDED.includes(name) && (word === undefined || typeof word === 'function');
}

function kindOf(word: unknown): string {
  if (!Array.isArray(word)) return `${typeof word === 'object' || typeof word === 'undefined' ? 'an' : 'a'} ${typeof word}`;
  const odd = word.findIndex((entry) => typeof entry !== 'string');
  return odd === -1 ? 'a list of names' : `a list holding ${kindOf(word[odd])}`;
}

const WORDED: readonly string[] = ['move', 'prompt', 'option'] satisfies readonly Exclude<keyof PanelLabels, 'destructive'>[];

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

const DEFAULT_PREFERENCES = 'what definePlayerPreferences returns, such as `export default preferences;`.';

// The preferences module's default export, checked. A file with only a named export predates this convention and its board still works, so the page draws without the menu's items.
function preferencesOf(preferences: Module | undefined): PlayerPreferences | undefined {
  if (preferences === undefined) return undefined;
  const declared = preferences.default;
  if (declared === undefined) {
    console.error(`src/ui/preferences.ts has no default export, so the game controls menu does not list the game's preferences. Default-export ${DEFAULT_PREFERENCES}`);
    return undefined;
  }
  if (!isRecord(declared) || !isRecord(declared.declarations) || typeof declared.use !== 'function') {
    throw new Error(`src/ui/preferences.ts must default-export ${DEFAULT_PREFERENCES}`);
  }
  return declared as unknown as PlayerPreferences;
}

/** Mount a table page in the frame a host page holds: the game's board, if it has one, in BoardSmith's shell with the Action Panel, the players and the message log, wording moves, prompts and options as the game's labels module says, listing its preferences module's preferences in the game controls menu, keeping the panel open for any move its coverage module does not name, and marking the seats the table waits on unless marksWaiting is false. */
export function mountTable(
  target: string | Element,
  options: { readonly board?: Component; readonly labels?: Module; readonly coverage?: Module; readonly preferences?: Module; readonly playerStats?: Component; readonly playerDetails?: Component; readonly firstTurnTip?: FirstTurnTip; readonly marksWaiting?: false } = {},
): void {
  const labels = labelsOf(options.labels);
  const coverage = coverageOf(options.coverage, options.board);
  const preferences = preferencesOf(options.preferences);
  applyTheme();
  const host = window.parent;
  const frame = connectFrame((message) => {
    host.postMessage(message, '*');
  }, options.firstTurnTip);
  window.addEventListener('message', (event) => {
    if (event.source === host) frame.receive(event.data);
  });
  createApp(TablePage, { frame, board: options.board, labels, coverage, preferences, playerStats: options.playerStats, playerDetails: options.playerDetails, marksWaiting: options.marksWaiting !== false }).mount(target);
  host.postMessage({ source: PAGE, type: 'game_ready', hostBar: true, playback: true, revealsGameOver: true } satisfies FramePageMessage, '*');
}
