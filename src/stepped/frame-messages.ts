import type { SeatOffers } from './moves.js';
import type { Json } from './state.js';
import type { HostAction, HostChrome } from '../ui/hostChrome.js';

// What a table page and the host page that frames it post each other, in types alone, so a host compiles none of the page's UI (#2192).

type Host = 'shufflewick';
type Page = 'shufflewick-game';

type Picks = Readonly<Record<string, unknown>>;

/** What a table shows one seat: its view, the derived values for it, the moves it may make now, and whether it may take its last move back. A spectator has no moves. */
export interface TableView {
  readonly data: Json;
  readonly derived: Json;
  readonly offers?: SeatOffers;
  /** True when the engine's canUndo lets the seat take back its last move now; the panel offers Undo only then. */
  readonly canUndo?: boolean;
  /** When the time limit running now runs out, in milliseconds on this page's clock as `Date.now()` reads it; null or absent when none runs. */
  readonly deadline?: number | null;
}

/** A table's answer: done, or the reason it was refused. */
export type Answer<X = {}> = ({ readonly ok: true } & X) | { readonly ok: false; readonly reason: string };

/** One seat the host names. */
export interface RosterPlayer {
  readonly seat: number;
  readonly name: string;
}

/** The seat the page shows, or a spectator, who holds none. */
export type Viewer = number | 'spectator';

/** The players a host seats and the one its page shows. A world's lists only the seats held now, so the host sends it again as they change. */
export interface Roster {
  readonly viewer: Viewer;
  readonly players: readonly RosterPlayer[];
}

// The settings a host's init gives the page it frames; each is left out to keep what the page has.
export interface HostSettings {
  readonly theme?: Readonly<Record<string, string>>;
  readonly scheme?: 'light' | 'dark' | 'auto';
  // Whether the Action Panel starts open for a player who has never chosen, such as from their account.
  readonly actionPanel?: 'open' | 'closed';
  // Whether the game's first-turn tip may show; a tutorial sends false.
  readonly firstTurnTip?: boolean;
}

/** What a table page tells the host page that frames it. Its game_ready says it draws the host's bar, so the host can drop its own, and that it sends playback and game_over_shown, so the host may wait for them. */
export type FramePageMessage =
  | { readonly source: Page; readonly type: 'game_ready'; readonly hostBar: true; readonly playback: true; readonly revealsGameOver: true }
  // Sent once the page shows the game's result, after any playback of the moves that led to it.
  | { readonly source: Page; readonly type: 'game_over_shown' }
  | HostActionMessage
  // Sent after every game_state with events and whenever it changes, naming the last eventsId the page was sent: a host holds its bots while a seat's page holds every move, and its own result while any playback runs.
  | { readonly source: Page; readonly type: 'playback'; readonly holding: boolean; readonly playing: boolean; readonly eventsId?: number }
  | { readonly source: Page; readonly type: 'server_request'; readonly requestId: string; readonly op: 'nextPick'; readonly payload: { readonly move: string; readonly picks: Picks } }
  | { readonly source: Page; readonly type: 'server_request'; readonly requestId: string; readonly op: 'play'; readonly payload: { readonly move: string; readonly picks: Picks; readonly step: number } }
  | { readonly source: Page; readonly type: 'server_request'; readonly requestId: string; readonly op: 'undo'; readonly payload: { readonly step: number } };

/** One of the host's bar items, picked. The page names the action and the host decides what it does. */
export type HostActionMessage = { readonly source: Page; readonly type: 'host_action'; readonly action: HostAction };

/** What the host page sends the table page it frames. The page checks each one, since any frame can post. */
export type FrameHostMessage =
  | ({ readonly source: Host; readonly type: 'init' } & HostSettings)
  // Sent after init and again whenever the seats or the viewer change.
  | ({ readonly source: Host; readonly type: 'roster' } & Roster)
  | {
      readonly source: Host;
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
      /** The seats the table waits on now: each with an available move the rules' `optional` list does not name, as a host asks a bot to move. The page marks their tokens; left out, it marks none. */
      readonly awaiting?: readonly number[];
      /** When the time limit running now runs out, on the host's clock; null or absent when none runs. */
      readonly deadlineAt?: number | null;
      /** The host's clock when it sent this state, which a deadline needs. */
      readonly serverNow?: number;
      /** The host page's clock when this state reached it, kept when it posts the state again, which a deadline needs. */
      readonly receivedAt?: number;
    }
  | { readonly source: Host; readonly type: 'server_response'; readonly requestId: string; readonly result: Answer<{ readonly next?: unknown }> }
  // The host could not reach the table, so it cannot say whether the request got there; never a refusal by the rules.
  | { readonly source: Host; readonly type: 'server_unreachable'; readonly requestId: string }
  | ({ readonly source: Host; readonly type: 'host_chrome' } & HostChrome)
  | { readonly source: Host; readonly type: 'safe_area'; readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
