// Every message between a game page and the page that frames it, and the readers both sides use. A page here is a table, world, solo, tutorial or real-time page.
import type { GameEnding } from '../../stepped/ending.js';
import type { SeatChoices } from '../../stepped/moves.js';
import type { Json } from '../../stepped/state.js';
import { each, flag, given, line, listOf, mapOf, matching, oneOf, optional, orNull, pixels, record, refuse, seat, shape, text, time, where, whole, type Reader } from './read.js';

/**
 * The version of the messages below, which every message carries as its `boardsmith` field. A new message or a new
 * optional field raises it, and each side passes over what it does not know.
 */
export const PAGE_FORMAT_VERSION = 3;
/** The oldest version this BoardSmith still reads. A change that is not an addition raises it to PAGE_FORMAT_VERSION. */
export const FIRST_PAGE_FORMAT = 1;

/** The items a host may offer in its bar. A page names one and never a URL, so a game cannot send its host anywhere. */
export const HOST_ACTIONS = ['home', 'help', 'chat', 'messages', 'report_bug', 'leave', 'copy_lesson_link', 'reload_update'] as const;
export type HostAction = (typeof HOST_ACTIONS)[number];

type Theme = Readonly<Record<string, string>>;

/** The bar a host offers. The page draws it. */
export interface HostChrome {
  /** The items offered now, each once; `reload_update` only while an update is waiting. */
  readonly items: readonly HostAction[];
  readonly unread?: { readonly chat?: number; readonly messages?: number };
  readonly connection?: 'good' | 'slow' | 'lost';
  /** Where Help opens; without it, Help sends host_action. */
  readonly helpUrl?: string;
  /** A line about pacing or bots at work, such as 'Bots are taking their turns'. */
  readonly notice?: string;
  /** --bsg-* tokens for the bar alone. */
  readonly theme?: Theme;
}

/** The host's settings for a page; each is left out to keep what the page has. */
export interface HostSettings {
  /** --bsg-* tokens, such as each seat's colour as --bsg-seat-N. */
  readonly theme?: Theme;
  readonly scheme?: 'light' | 'dark' | 'auto';
  /** Whether the Action Panel starts open for a player who has never chosen, such as from their account. */
  readonly actionPanel?: 'open' | 'closed';
  /** False to never show the game's first-turn tip. */
  readonly firstTurnTip?: boolean;
}

/** The frame's safe areas in CSS pixels, which only the host page can measure. */
export interface SafeArea {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface RosterPlayer {
  readonly seat: number;
  readonly name: string;
}

/** The seat the page shows, or a spectator, who holds none. */
export type Viewer = number | 'spectator';

/** The players a host seats and the one its page shows. A world's lists only the seats held now. For display only: it grants no seat any view or move. */
export interface Roster {
  readonly viewer: Viewer;
  readonly players: readonly RosterPlayer[];
}

/** What a table shows one seat: its view, the derived values for it, the moves it may make now, and whether it may take its last move back. A spectator has no moves. */
export interface ShownView {
  readonly data: Json;
  readonly derived: Json;
  readonly offers?: SeatChoices;
  /** True when the rules let the seat take back its last move now; the panel offers Undo only then. */
  readonly canUndo?: boolean;
}

/** The time limit running now. */
export interface TimeLimit {
  /** When it runs out, on the host's server clock. */
  readonly deadlineAt: number;
  /** The server's clock when it sent this state. */
  readonly serverNow: number;
  /** The host page's clock when this state reached it, kept when it posts the state again. */
  readonly receivedAt: number;
}

/** What a page shows of a table or world now: the whole of it, never a change to what it had. */
export interface GameState {
  readonly view: ShownView;
  /** The whole message log this seat may read. */
  readonly log: readonly string[];
  /** The events the move that led to this view emitted to this seat; sent once, never with a view sent again. */
  readonly events?: readonly Json[];
  /** The host's name for these events, sent with them, which the page's playback gives back. */
  readonly eventsId?: number;
  /** Null while the game goes on. A world that ended has no winners: `{ winners: [] }`. */
  readonly ending: GameEnding | null;
  /** The seats the table waits on now: each with an available move that is not `optional`. Left out, the page marks none. */
  readonly awaiting?: readonly number[];
  /** Null or left out when none runs. */
  readonly timeLimit?: TimeLimit | null;
}

/** An answer: done, or the reason it was refused. */
export type Answer<X = {}> = ({ readonly ok: true } & X) | { readonly ok: false; readonly reason: string };

/** Each seat's player name, seat 1 first, one for every seat of the match; null for a seat the host does not name. */
export type SeatNames = readonly (string | null)[];

/** One thing done in a solo run, the player's or a bot's, in the order it was done: a move with its picks, `timedOut` when it was made for a seat whose time ran out, or an undo. */
export type SoloMove = { readonly seat: number; readonly move: string; readonly picks: Readonly<Record<string, Json>>; readonly timedOut?: true } | { readonly seat: number; readonly undo: true };

/** A solo run: its seed and everything done in it, which replay it exactly in the game version that made it. */
export interface SoloRun {
  readonly seed: string;
  readonly moves: readonly SoloMove[];
}

type Picks = Readonly<Record<string, unknown>>;

/** What a page asks of its table, which answers from the game's own rules. */
export type TableRequest =
  | { readonly op: 'nextPick'; readonly payload: { readonly move: string; readonly picks: Picks } }
  | { readonly op: 'play'; readonly payload: { readonly move: string; readonly picks: Picks; readonly step: number } }
  | { readonly op: 'undo'; readonly payload: { readonly step: number } };

/** What a game page sends the page that frames it. */
export type FromPage =
  // The page is loaded. It goes to any window that frames the page, so it says nothing else; the page sends the rest only to the origin that answers it.
  | { readonly type: 'ready' }
  // One of the host's bar items, picked. The host decides what it does.
  | { readonly type: 'host_action'; readonly action: HostAction }
  // A table or world page's request, answered with `answer` or `unreachable`.
  // `viewer` is whom the page showed as it asked, left out before any roster: a host that turns one page to another viewer passes over a request still on its way from the last. It grants nothing, as the page says it.
  | ({ readonly type: 'request'; readonly requestId: string; readonly viewer?: Viewer } & TableRequest)
  // Sent after every game_state with events and whenever it changes: `holding` while the page holds every move, which bots wait for, and `playing` while any playback runs, which the host's own result waits for.
  | { readonly type: 'playback'; readonly holding: boolean; readonly playing: boolean; readonly eventsId?: number }
  // The table, world or solo page shows the game's result, after any playback of the moves that led to it.
  | { readonly type: 'game_over_shown' }
  // The learner has passed every lesson of a tutorial page.
  | { readonly type: 'lessons_passed' }
  // A real-time page needs its relay's address, once for each try; answered with `relay_address`, `unreachable` or a refusing `answer`.
  | { readonly type: 'relay_request'; readonly requestId: string }
  // A real-time game ended. Sent again after a reload or reconnect that leaves it ended.
  | { readonly type: 'game_over'; readonly ending: GameEnding }
  // A solo run so far, sent whole after each move so the host can keep it and resume it.
  | ({ readonly type: 'solo_progress' } & SoloRun)
  // A solo run ended; sent again when the host resumes a run that had. The player's score is `ending.scores[1]`.
  | ({ readonly type: 'solo_over'; readonly ending: GameEnding } & SoloRun)
  // The solo run cannot start, resume or go on, such as one saved in an older version of the game; the host may start a new one.
  | { readonly type: 'solo_failed'; readonly reason: string };

/** What the page that frames a game page sends it. */
export type FromHost =
  // The first answer to `ready`, and again when a setting changes.
  | ({ readonly type: 'init' } & HostSettings)
  | ({ readonly type: 'safe_area' } & SafeArea)
  | ({ readonly type: 'host_chrome' } & HostChrome)
  | ({ readonly type: 'roster' } & Roster)
  | ({ readonly type: 'game_state' } & GameState)
  | { readonly type: 'answer'; readonly requestId: string; readonly result: Answer<{ readonly next?: unknown }> }
  // The host could not reach the table or relay, so it cannot say whether the request got there; never a refusal.
  | { readonly type: 'unreachable'; readonly requestId: string }
  | {
      readonly type: 'relay_address';
      readonly requestId: string;
      /** A ws: or wss: address with no #fragment, authorised for this one try. */
      readonly url: string;
      /** Left out to name no seat. */
      readonly names?: SeatNames;
    }
  // Start a solo run: a new one, one from a fixed seed, or with `moves` too, one left before.
  | { readonly type: 'solo_start'; readonly seed?: string; readonly moves?: readonly SoloMove[] };

type Body<M> = M extends unknown ? Omit<M, 'type'> : never;
type PageBody<T extends FromPage['type']> = Body<Extract<FromPage, { type: T }>>;
type HostBody<T extends FromHost['type']> = Body<Extract<FromHost, { type: T }>>;

// Only --bsg- tokens, so a host's theme cannot inject other CSS.
export const THEME_TOKEN = /^--bsg-[a-z0-9-]+$/;
const theme: Reader<Theme> = mapOf(THEME_TOKEN, "map --bsg- tokens to text, such as { '--bsg-accent': '#00d9ff' }", text);

const requestId = line;
const count = whole(0);
const step = whole(0);
const picks = record<Picks>();

const TABLE_REQUESTS: { readonly [Op in TableRequest['op']]: Reader<Extract<TableRequest, { op: Op }>['payload']> } = {
  nextPick: shape({ move: line, picks }),
  play: shape({ move: line, picks, step }),
  undo: shape({ step }),
};

const seats = each(listOf(seat), 'seat');
const SEAT_KEY = /^[1-9]\d*$/;
const readEnding = shape<{ readonly winners?: readonly number[]; readonly draw?: true; readonly scores?: Readonly<Record<number, number>> }>({
  winners: optional(seats),
  draw: optional(oneOf(true)),
  scores: optional(mapOf(SEAT_KEY, 'map each seat to its score', (value, at) => (Number.isFinite(value) ? (value as number) : refuse(at, 'be a finite number')))),
});
const ending = where(readEnding, ({ winners, draw }) => (winners === undefined) !== (draw === undefined), 'winners', 'list the winning seats, or be left out with draw: true for a draw') as Reader<GameEnding>;

const soloMove: Reader<SoloMove> = (value, at) => {
  const { undo } = record<{ readonly undo?: unknown }>()(value, at);
  return undo === undefined
    ? shape<Extract<SoloMove, { move: string }>>({ seat, move: line, picks: record(), timedOut: optional(oneOf(true)) })(value, at)
    : shape<Extract<SoloMove, { undo: true }>>({ seat, undo: oneOf(true) })(value, at);
};
const soloRun = { seed: line, moves: listOf(soloMove) };

const viewer: Reader<Viewer> = (value, at) => (value === 'spectator' ? value : seat(value, at));

const FROM_PAGE: { readonly [T in FromPage['type']]: Reader<PageBody<T>> } = {
  ready: shape<PageBody<'ready'>>({}),
  host_action: shape<PageBody<'host_action'>>({ action: oneOf(...HOST_ACTIONS) }),
  request: (value, at) => {
    const { op, ...asked } = shape<{ requestId: string; viewer?: Viewer; op: TableRequest['op']; payload: unknown }>({ requestId, viewer: optional(viewer), op: oneOf('nextPick', 'play', 'undo'), payload: given() })(value, at);
    return { op, ...asked, payload: TABLE_REQUESTS[op](asked.payload, 'payload') } as PageBody<'request'>;
  },
  playback: shape<PageBody<'playback'>>({ holding: flag, playing: flag, eventsId: optional(count) }),
  game_over_shown: shape<PageBody<'game_over_shown'>>({}),
  lessons_passed: shape<PageBody<'lessons_passed'>>({}),
  relay_request: shape<PageBody<'relay_request'>>({ requestId }),
  game_over: shape<PageBody<'game_over'>>({ ending }),
  solo_progress: shape<PageBody<'solo_progress'>>(soloRun),
  solo_over: shape<PageBody<'solo_over'>>({ ...soloRun, ending }),
  solo_failed: shape<PageBody<'solo_failed'>>({ reason: line }),
};

const roster = shape<HostBody<'roster'>>({ viewer, players: each(listOf(shape<RosterPlayer>({ seat, name: line })), 'seat', (player) => player.seat) });

// The rules make these, so only what the page reads before it knows the game is checked.
const offers = shape<SeatChoices>({ step, moves: listOf(record()), first: record() });
const view = shape<ShownView>({ data: given(), derived: given(), offers: optional(offers), canUndo: optional(flag) });
const gameState = shape<HostBody<'game_state'>>({
  view,
  log: listOf(text),
  events: optional(listOf(given<Json>())),
  eventsId: optional(count),
  ending: orNull(ending),
  awaiting: optional(seats),
  timeLimit: optional(orNull(shape<TimeLimit>({ deadlineAt: time, serverNow: time, receivedAt: time }))),
});

const hostChrome = shape<HostBody<'host_chrome'>>({
  items: each(listOf(oneOf(...HOST_ACTIONS)), 'item'),
  unread: optional(shape<NonNullable<HostChrome['unread']>>({ chat: optional(count), messages: optional(count) })),
  connection: optional(oneOf('good', 'slow', 'lost')),
  helpUrl: optional(matching(/^https?:\/\/\S+$/, 'be an http:// or https:// address')),
  notice: optional(line),
  theme: optional(theme),
});

const result: Reader<HostBody<'answer'>['result']> = (value, at) => {
  const { ok } = shape<{ ok: boolean }>({ ok: flag })(value, at);
  return ok
    ? shape<{ ok: true; next?: unknown }>({ ok: oneOf(true), next: optional(given()) })(value, at)
    : shape<{ ok: false; reason: string }>({ ok: oneOf(false), reason: text })(value, at);
};

const FROM_HOST: { readonly [T in FromHost['type']]: Reader<HostBody<T>> } = {
  init: shape<HostBody<'init'>>({
    theme: optional(theme),
    scheme: optional(oneOf('light', 'dark', 'auto')),
    actionPanel: optional(oneOf('open', 'closed')),
    firstTurnTip: optional(flag),
  }),
  safe_area: shape<HostBody<'safe_area'>>({ top: pixels, right: pixels, bottom: pixels, left: pixels }),
  host_chrome: where(hostChrome, ({ items, helpUrl }) => helpUrl === undefined || items.includes('help'), 'items', "include 'help' to send a helpUrl, which is where Help opens"),
  roster: where(roster, (sent) => sent.viewer === 'spectator' || sent.players.some((player) => player.seat === sent.viewer), 'viewer', "be one of the seats players lists, or 'spectator' for a viewer who holds none"),
  game_state: where(gameState, ({ events, eventsId }) => (events === undefined) === (eventsId === undefined), 'eventsId', 'be sent with events, and only with them'),
  answer: shape<HostBody<'answer'>>({ requestId, result }),
  unreachable: shape<HostBody<'unreachable'>>({ requestId }),
  relay_address: shape<HostBody<'relay_address'>>({
    requestId,
    // A browser refuses a WebSocket address with a fragment.
    url: matching(/^wss?:\/\/[^\s/?#]+[^\s#]*$/, 'be a ws:// or wss:// address with no #fragment'),
    names: optional(listOf(orNull(line))),
  }),
  solo_start: where(
    shape<HostBody<'solo_start'>>({ seed: optional(line), moves: optional(listOf(soloMove)) }),
    ({ seed, moves }) => moves === undefined || seed !== undefined,
    'seed',
    'be sent with moves, since they replay only from the seed they were made with',
  ),
};

/** The page format a built game's page speaks, as its manifest's `pageFormat` names it. */
export interface PageFormat {
  /** The version its messages carry. */
  readonly version: number;
  /** The oldest version it reads. */
  readonly oldest: number;
}
export const PAGE_FORMAT: PageFormat = { version: PAGE_FORMAT_VERSION, oldest: FIRST_PAGE_FORMAT };

/** Why this side cannot host a page, from its manifest's `pageFormat`, or null when each reads what the other sends. */
export function pageFormatProblem(pageFormat: unknown): string | null {
  const { version, oldest } = (pageFormat ?? {}) as Partial<PageFormat>;
  if (!Number.isInteger(version) || !Number.isInteger(oldest) || version! < FIRST_PAGE_FORMAT) {
    return `The game's page was built for page format ${JSON.stringify(version) ?? 'none'}, and a host reads version ${FIRST_PAGE_FORMAT} or later. Rebuild the game with a current BoardSmith.`;
  }
  if (oldest! <= PAGE_FORMAT_VERSION) return null;
  return `The game's page reads page format ${oldest} or later, and this host sends version ${PAGE_FORMAT_VERSION}. Update the host's BoardSmith.`;
}

// A message as it is posted.
export const posted = <M extends FromPage | FromHost>(message: M): M & { readonly boardsmith: number } => ({ boardsmith: PAGE_FORMAT_VERSION, ...message });

// A window hears every sender, so a message with no `boardsmith` field is passed over, as is a kind a newer version added.
function read(data: unknown, readers: Readonly<Record<string, Reader<object>>>, sender: string): object | null {
  if (typeof data !== 'object' || data === null || !Object.hasOwn(data, 'boardsmith')) return null;
  const { boardsmith: version, type } = data as { readonly boardsmith: unknown; readonly type?: unknown };
  const name = typeof type === 'string' ? type : JSON.stringify(type) ?? 'untyped';
  const ignored = (problem: string) => new Error(`[boardsmith] ${sender} ${name} message was ignored: ${problem}`);
  if (!Number.isInteger(version) || (version as number) < FIRST_PAGE_FORMAT) {
    throw ignored(`its page format is version ${JSON.stringify(version)}, and this side reads version ${FIRST_PAGE_FORMAT} or later. Rebuild and publish the game with a current BoardSmith, or update the host's.`);
  }
  if (!Object.hasOwn(readers, name)) {
    if ((version as number) > PAGE_FORMAT_VERSION) return null;
    throw ignored(`there is no such message. It may be one of ${Object.keys(readers).join(', ')}.`);
  }
  try {
    return { type: name, ...readers[name]!(data, '') };
  } catch (error) {
    throw ignored((error as Error).message);
  }
}

/** Read what a host's window heard from a game page: the message with only its own fields, or null for one that is not a message a host of this version reads. Throws, saying what is wrong, for one it cannot read. */
export const readFromPage = (data: unknown): FromPage | null => read(data, FROM_PAGE, "The game page's") as FromPage | null;

/** Read what a game page's window heard from its host, as `readFromPage` does. */
export const readFromHost = (data: unknown): FromHost | null => read(data, FROM_HOST, "The host's") as FromHost | null;
