import { computed, createApp, shallowRef, watch } from 'vue';
import { applyTheme } from '../../ui/theme.js';
import { applySafeArea } from '../../ui/safe-area.js';
import type { Answer, FromHost, FromPage, GameState, HostAction, HostChrome, Roster, TableRequest } from '../../ui/host/format.js';
import { joinHost, requestIds, type Host } from '../../ui/host/join.js';
import type { ActionPanelSeed } from '../../ui/composables/actionPanel.js';
import { definedUi, type AnyTableUi, type UiModule } from '../../ui/define-ui.js';
import TablePage from './TablePage.vue';
import type { GameEnding } from '../ending.js';
import type { GameRules } from '../moves.js';
import { withNames } from './seat-names.js';
import { createSeat, type Seat, type TableLink, type TableView } from './seat.js';

/** One seat's page, talking to its table over the messages of the frame that holds it. */
export interface Frame {
  readonly seat: Seat<GameRules<unknown>>;
  readonly log: readonly string[];
  /** How the game ended, once the board has played back the moves that led to it. */
  readonly ending: GameEnding | null;
  readonly hostBar: HostBarState;
  /** The host's last roster; null until it sends one. */
  readonly roster: Roster | null;
  /** The roster the view the seat shows was sent under: its viewer, and the seats it can hold. Null until the host sends a roster. */
  readonly viewRoster: Roster | null;
  /** The host's setting for whether the Action Panel starts open; null when it sends none. */
  readonly actionPanelSeed: ActionPanelSeed | null;
  /** The game's first-turn tip while it shows: to a seated player who has neither dismissed it nor made a move in any game of this game, unless the host's init turned it off. */
  readonly firstTurnTip: string | null;
  /** The seats the host says the table waits on: as they were before a playback while it runs, and none when it sends no list. */
  readonly awaiting: readonly number[];
  /** Whether the table is a world. */
  readonly world: boolean;
  dismissFirstTurnTip(): void;
  /** Take a message from the host page. */
  receive(message: FromHost): void;
}

/** The bar the host offers a page it frames: null until the host sends one. */
export interface HostBarState {
  readonly chrome: HostChrome | null;
  take(chrome: HostChrome): void;
  choose(action: HostAction): void;
}

export function joinHostBar(post: (message: FromPage) => void): HostBarState {
  const chrome = shallowRef<HostChrome | null>(null);
  return {
    get chrome() {
      return chrome.value;
    },
    take(offered) {
      chrome.value = offered;
    },
    choose: (action) => post({ type: 'host_action', action }),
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

// The time limit moved onto this page's clock by how far the host's clock was ahead when the state arrived.
const deadlineOf = ({ timeLimit }: GameState): number | null => (timeLimit ? timeLimit.deadlineAt - (timeLimit.serverNow - timeLimit.receivedAt) : null);

// A finished game takes no more moves, so every seat watches it.
const viewOf = (state: GameState): TableView => (state.ending === null ? { ...state.view, deadline: deadlineOf(state) } : { data: state.view.data, derived: state.view.derived });

/** A seat whose table is the host page, reached by posting it messages. */
export function connectFrame(post: (message: FromPage) => void, { firstTurnTip: tip, world }: Pick<PageOptions, 'firstTurnTip' | 'world'> = {}): Frame {
  const waiting = new Map<string, { readonly resolve: (answer: Answer<{ readonly next?: unknown }>) => void; readonly reject: (lost: Error) => void }>();
  const nextId = requestIds();
  const ask = (request: TableRequest) =>
    new Promise<Answer<{ readonly next?: unknown }>>((resolve, reject) => {
      const requestId = nextId();
      waiting.set(requestId, { resolve, reject });
      post({ type: 'request', requestId, ...request });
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
  const roster = shallowRef<Roster | null>(null);
  // Two guests can share a name, and one can be called "You" as the page calls its reader, or "Sam (seat 2)" as it calls another, so each is told apart by seat wherever the page names them.
  const names = computed(() => {
    const players = (roster.value?.players ?? []).map(({ seat: number, name }) => ({ number, name: name.trim() }));
    const sharing = new Map<string, number>();
    for (const { name } of players) sharing.set(name, (sharing.get(name) ?? 0) + 1);
    return new Map(players.map(({ number, name }) => [number, sharing.get(name)! > 1 || /^you$|\(seat \d+\)$/i.test(name) ? `${name} (seat ${number})` : name]));
  });
  const seat = createSeat<GameRules<unknown>>(link, (number) => names.value.get(number));
  const log = shallowRef<readonly string[]>([]);
  const ending = shallowRef<GameEnding | null>(null);
  const hostBar = joinHostBar(post);
  const viewRoster = shallowRef<Roster | null>(null);
  const actionPanelSeed = shallowRef<ActionPanelSeed | null>(null);
  const awaiting = shallowRef<readonly number[]>([]);
  let eventsId: number | undefined;
  // A hold that leaves the players moves leaves the bots theirs too.
  const playback = (): 'none' | 'open' | 'all' => (seat.holding === null ? 'none' : seat.holding.open.length === 0 ? 'all' : 'open');
  const tellPlayback = () => post({ type: 'playback', holding: playback() === 'all', playing: playback() !== 'none', ...(eventsId === undefined ? {} : { eventsId }) });
  watch(playback, tellPlayback, { flush: 'sync' });
  // The log as it was when a playback began, so it does not tell what the board has yet to show.
  const heldLog = shallowRef<readonly string[] | null>(null);
  // A world gives a seat somebody left to somebody else, so the roster cannot say who a line was about.
  const shownLog = computed(() => {
    const lines = heldLog.value ?? log.value;
    return world ? lines : lines.map((line) => withNames(line, seat.nameOf));
  });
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
    if (shown !== null && before === null) post({ type: 'game_over_shown' });
  });

  const settled = (requestId: string) => {
    const asked = waiting.get(requestId);
    waiting.delete(requestId);
    return asked;
  };

  const unasked = () => {};
  const handlers: { readonly [Type in FromHost['type']]: (message: Extract<FromHost, { type: Type }>) => void } = {
    answer: ({ requestId, result }) => settled(requestId)?.resolve(result),
    unreachable: ({ requestId }) => settled(requestId)?.reject(new Error(`The host could not reach the table for request ${requestId}.`)),
    game_state: (state) => {
      ending.value = state.ending;
      viewRoster.value = roster.value;
      const held = playback();
      if (state.eventsId !== undefined) eventsId = state.eventsId;
      try {
        void seat.show(viewOf(state), state.events);
      } finally {
        // Set after the events, whose playback keeps the log and the seats waited on from before them.
        log.value = state.log;
        awaiting.value = state.awaiting ?? [];
        // The host waits to hear whether a view's events started a playback before its bots move; a playback started here was told as it began.
        if ((state.events?.length ?? 0) > 0 && playback() === held) tellPlayback();
      }
    },
    init: ({ theme, scheme, actionPanel, firstTurnTip }) => {
      applyTheme(theme, { scheme });
      if (actionPanel !== undefined) actionPanelSeed.value = actionPanel;
      if (firstTurnTip !== undefined) tipOff.value = !firstTurnTip;
    },
    roster: (named) => {
      // The page opens for its first viewer, so any view it already has is theirs.
      if (roster.value === null) viewRoster.value = named;
      else if (named.viewer !== roster.value.viewer) {
        seat.reset();
        // The log held for a playback is the viewer before's.
        heldLog.value = null;
      }
      roster.value = named;
    },
    host_chrome: (chrome) => hostBar.take(chrome),
    safe_area: applySafeArea,
    // For a real-time or solo page.
    relay_address: unasked,
    solo_start: unasked,
  };

  const receive = (message: FromHost): void => (handlers[message.type] as (message: FromHost) => void)(message);

  return {
    seat,
    get log() {
      return shownLog.value;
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
    world: world === true,
    dismissFirstTurnTip: dismissTip,
    receive,
  };
}

/** What a game gives the page that shows its table. */
export interface PageOptions {
  readonly ui?: UiModule;
  readonly firstTurnTip?: FirstTurnTip;
  readonly marksWaiting?: false;
  readonly world?: true;
}

/** Mount the table page on what `post` reaches: what the game's src/ui/index.ts defines, if it has one, in BoardSmith's shell with the Action Panel, the players and the message log, marking the seats the table waits on unless marksWaiting is false. */
export function mountPage(target: string | Element, options: PageOptions & { readonly stateView?: boolean }, post: (message: FromPage) => void): Frame {
  const ui: AnyTableUi | undefined = options.ui && definedUi(options.ui);
  applyTheme();
  const frame = connectFrame(post, options);
  createApp(TablePage, { frame, ui, marksWaiting: options.marksWaiting !== false, stateView: options.stateView === true }).mount(target);
  return frame;
}

/** Mount a table page in the frame a host page holds, whose table is the host's. */
export function mountTable(target: string | Element, options: Parameters<typeof mountPage>[1] = {}): void {
  let host: Host | null = null;
  const frame = mountPage(target, options, (message) => host?.post(message));
  host = joinHost(frame.receive);
}
