// Sources differ from the table protocol's so a world host paired with a table shell by mistake is inert, not half-consumed.

import type { WorldActionOffer } from '../../world/contract.js';
import type { WorldOrder } from '../../world/orders.js';
import type { HostAction, HostChrome } from '../hostChrome.js';

/** What the HOST page stamps on everything it sends into the world frame. */
export const WORLD_HOST_SOURCE = 'shufflewick-world';

/** What the world UI stamps on everything it sends back out. */
export const WORLD_UI_SOURCE = 'shufflewick-world-ui';

// Twenty seconds because the first frame waits on a Durable Object waking and hydrating its partitions.
export const WORLD_HELLO_TIMEOUT_MS = 20_000;

export const WORLD_COMMAND_TIMEOUT_MS = 20_000;

/**
 * How many narrated lines a world UI keeps at once; the oldest are dropped.
 *
 * This is the shell's bound, not a game's. A game that wants a longer memory
 * of what was said keeps it in its own state.
 */
export const WORLD_NARRATION_KEPT = 200;

export type { WorldActionOffer } from '../../world/contract.js';

/**
 * One thing that happened, as the world addressed it: the scope the game
 * named and the payload the game wrote.
 *
 * The audience is not on the wire: a UI is never told which other seats an
 * event was addressed to.
 *
 * A notice arrives here too. `ctx.world.notify(seat, ...)` reaches a connected
 * seat at once as a narration on the reserved scope `"notice"`, addressed to
 * that seat alone; the same notice also waits in the seat's notice box until
 * the game takes it. No partition may be named `notice`.
 *
 * `payload` is the game's own shape and stays `unknown`: written by the game's
 * rules and read by the game's UI.
 *
 * Narration is not state: it is delivered once, on its own message, not
 * re-sent with every `world_state` push.
 */
export interface WorldNarration {
  readonly scope: string;
  readonly payload: unknown;
  /**
   * The sentence to log, if the game wrote one, in the same shape a table's
   * `game.messages` has. Optional: an event with no `text` puts no line in the log.
   */
  readonly text?: string;
  /**
   * The line's kind, passed verbatim to `GameHistory` as a table's message log
   * carries it. Presentation only; the shell never reads it as a rule.
   */
  readonly type?: string;
}

/**
 * One seat's identity, as the host knows it.
 *
 * A world has no lobby, so the host composes names and BoardSmith never
 * derives one. A host that sends nothing gets seat-numbered rows.
 */
export interface WorldPlayer {
  readonly seat: number;
  readonly name: string;
  readonly color?: string;
}

/**
 * Where the player is with respect to the world, as the host reports it.
 *
 * A world that refused you and a world you were watching until the socket
 * dropped are distinct phases, so a UI can say different things.
 */
export type WorldPhase = 'attaching' | 'watching' | 'lost' | 'refused';

/** What the host pushes whenever anything about the attachment changes. */
interface WorldStateMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'world_state';
  readonly phase: WorldPhase;
  /**
   * The world's projection for this player, as `viewsFor` answered it: a body
   * every seat shown the same thing shares byte for byte. `null` before the first one.
   */
  readonly view: unknown;
  /**
   * This player's own ids for the placeholders in `view`, in order, exactly as
   * `viewsFor` answered them beside it. The page puts them back with
   * `seatView` before anything reads the view; `[]` when it holds none.
   */
  readonly placeholders: readonly number[];
  /** The seat this player holds, or `null` before the world has said. */
  readonly seat: number | null;
  /**
   * Which committed state this projection is of.
   *
   * A number that moves whenever the host commits a change to the world, and
   * never otherwise. `world_offers` carries the same number, and a page applies
   * an offer set only when the two agree. It is the host's counter, comparable
   * only within one host's run.
   */
  readonly revision: number;
  /** The host's or the world's own sentence about the current state. */
  readonly notice: string | null;
  /** What the world's name is, for a UI that wants to say it. */
  readonly worldName: string | null;
  /**
   * The seats holding at least one open connection to this world right now,
   * platform-composed, or `null` when the host has no live claim to make
   * (before its socket has said anything, and from the moment it closes).
   *
   * Per seat, so a second tab changes nothing; derived from the open sockets
   * and never stored, so a parked world reports an empty set; and a seat that
   * left looks the same as one reconnecting. `null` is not `[]`: an empty
   * array says "nobody is here", which a UI must not say on a dead socket.
   */
  readonly presence: readonly number[] | null;
  /**
   * Who the seats are, host-composed, or absent when the host has no names to
   * give. See {@link WorldPlayer}: the shell renders seat numbers without it and
   * never derives a name of its own.
   */
  readonly players?: readonly WorldPlayer[];
}

/**
 * What this seat may do, and which committed state it may do it in.
 *
 * Sent as its own frame after the state, so the projection is not held up
 * while offers are enumerated. `revision` names the state the offers were
 * enumerated over, and a page shows a set only while that is the state on
 * screen. A page keeps the newest set it was sent and shows it once its state
 * arrives, since the two frames have no promised arrival order.
 *
 * An offer is not authorization: whether a command may run is decided when it
 * is submitted, against the state it finds.
 */
interface WorldOffersMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'world_offers';
  /** The `world_state.revision` these offers were enumerated over. */
  readonly revision: number;
  /** What this seat may do. Empty is an answer: it means this seat may do
   *  nothing at that state, not that the host has not said yet. */
  readonly actions: readonly WorldActionOffer[];
}

/**
 * What the world has just narrated to this frame's seat. Every message is
 * news not sent before, so a UI appends rather than replaces; `useWorldHost`
 * does that in its `events` ref.
 */
interface WorldEventsMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'world_events';
  readonly events: readonly WorldNarration[];
}

/** The host's answer to one command this UI sent. */
interface WorldResponseMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'world_response';
  readonly requestId: string;
  readonly ok: boolean;
  readonly message?: string;
  /** The refusal's code, when the world refused. `WorldRefusalCode` in
   *  `boardsmith/world`; a string here because a UI switches on it and must not
   *  fail to parse an answer from a host that knows a code it does not. */
  readonly code?: string;
  /**
   * True when this answer came from the order's receipt rather than from running
   * it: the world had already committed this order, so the handler did not run
   * again.
   */
  readonly replayed?: boolean;
}

/**
 * One pick, re-asked with the arguments bound so far.
 *
 * A world's offer resolves only the first selection, with nothing bound; a
 * later selection may read an earlier answer, so the offer carries its shape
 * only and the panel asks for it when the player reaches it.
 */
interface WorldPickResultMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'world_pick_result';
  readonly requestId: string;
  readonly ok: boolean;
  /** The selection, re-evaluated. Absent when the world refused. */
  readonly selection?: WorldActionOffer['selections'][number];
  readonly message?: string;
  /** The refusal's code, for a UI that switches on it. */
  readonly code?: string;
}

/**
 * What the draft in front of the player would cost, including a number typed
 * into the panel and never submitted.
 *
 * The lines are the game's, computed under the read-only facilities an offer
 * runs under, and advisory: the order that follows is validated against
 * whatever the world holds when it arrives.
 */
interface WorldQuoteResultMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'world_quote_result';
  readonly requestId: string;
  readonly ok: boolean;
  /** The lines to show, or `null` for a draft the game has nothing to say about
   *  yet. Absent when the world refused. */
  readonly quote?: readonly string[] | null;
  readonly message?: string;
  /** The refusal's code, for a UI that switches on it. */
  readonly code?: string;
}

/**
 * The host's settings for this player, sent once the frame loads, as
 * the table's `init` carries them. Every field is optional.
 */
interface WorldInitMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'init';
  /**
   * How the action panel starts for a player who has not chosen in this game,
   * from the host's account setting. Applies only where the game lets the panel
   * start closed (`actionBarStartsCollapsed`).
   */
  readonly actionPanel?: 'open' | 'closed';
}

/** The frame's safe areas in CSS pixels, sent on load and on every change. */
interface WorldSafeAreaMessage {
  readonly source: typeof WORLD_HOST_SOURCE;
  readonly type: 'safe_area';
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** What the host offers in the bar the world UI draws; a UI that never hears one offers no host items. */
type WorldHostChromeMessage = { readonly source: typeof WORLD_HOST_SOURCE; readonly type: 'host_chrome' } & HostChrome;

/**
 * Everything the host sends. A reader handles this union with one listener
 * and one switch; the individual message shapes are not exported.
 */
export type WorldHostMessage =
  | WorldStateMessage
  | WorldOffersMessage
  | WorldEventsMessage
  | WorldResponseMessage
  | WorldPickResultMessage
  | WorldQuoteResultMessage
  | WorldSafeAreaMessage
  | WorldInitMessage
  | WorldHostChromeMessage;

/** What one command becomes on the wire. */
interface WorldCommandMessage {
  readonly source: typeof WORLD_UI_SOURCE;
  readonly type: 'world_command';
  readonly requestId: string;
  /**
   * The order's durable identity.
   *
   * Minted by the page and written down before the command is sent, so a repeat
   * after a lost reply or a reload carries the same one, and the host answers
   * it from the order's receipt instead of running it a second time.
   * `requestId` is not a substitute: it lives only for one page load.
   */
  readonly order: WorldOrder;
  /** The action's name, from the offer this seat was given. */
  readonly action: string;
  /** Every selection's resolved value, by selection name. An element selection
   *  carries the element's id, which is what `chooseElement`'s wire encoding
   *  already is. */
  readonly args: Readonly<Record<string, unknown>>;
}

/** One pick's re-ask, with everything bound so far. */
interface WorldPickMessage {
  readonly source: typeof WORLD_UI_SOURCE;
  readonly type: 'world_pick';
  readonly requestId: string;
  /** The action being walked, from the offer this seat was given. */
  readonly action: string;
  /** Which of its selections to re-evaluate. */
  readonly selection: string;
  /** Every selection's value bound so far, by selection name. */
  readonly args: Readonly<Record<string, unknown>>;
}

/** The whole draft, priced by the game before it is submitted. */
interface WorldQuoteMessage {
  readonly source: typeof WORLD_UI_SOURCE;
  readonly type: 'world_quote';
  readonly requestId: string;
  /** The action being drafted, from the offer this seat was given. */
  readonly action: string;
  /**
   * Every selection as the player has drafted it so far, by selection name.
   *
   * A number typed and not submitted is included. A selection not yet reached
   * is absent, so an omitted optional quantity gets the game's own default
   * rather than zero.
   */
  readonly args: Readonly<Record<string, unknown>>;
}

/** "I am mounted; send me what you have." The host answers with a state frame. */
interface WorldReadyMessage {
  readonly source: typeof WORLD_UI_SOURCE;
  readonly type: 'world_ready';
  /** Set when the UI draws the host's bar itself, so the host can drop its own. */
  readonly hostBar?: true;
}

/** One of the host's bar items, chosen. The UI names the action and the host decides what it does. */
interface WorldHostActionMessage {
  readonly source: typeof WORLD_UI_SOURCE;
  readonly type: 'host_action';
  readonly action: HostAction;
}

export type WorldUiMessage =
  | WorldCommandMessage
  | WorldReadyMessage
  | WorldPickMessage
  | WorldQuoteMessage
  | WorldHostActionMessage;

/**
 * What re-asking one pick answers. A refusal resolves rather than rejects:
 * a world refuses legitimately and a panel should not treat it as an exception.
 */
export interface WorldPickOutcome {
  readonly ok: boolean;
  readonly selection?: WorldActionOffer['selections'][number];
  readonly message?: string;
  readonly code?: string;
}

/**
 * What quoting a draft answers. A refusal resolves, as a pick's does.
 * `quote: null` is not a refusal: the game has nothing to price about this draft yet.
 */
export interface WorldQuoteOutcome {
  readonly ok: boolean;
  readonly quote?: readonly string[] | null;
  readonly message?: string;
  readonly code?: string;
}

/**
 * What acting on a world answers. A refusal resolves rather than rejects:
 * a world refuses commands constantly and legitimately.
 */
export interface WorldActionOutcome {
  readonly ok: boolean;
  readonly message?: string;
  readonly code?: string;
  /**
   * True when the world answered from this order's receipt rather than by
   * running it again.
   */
  readonly replayed?: boolean;
}
