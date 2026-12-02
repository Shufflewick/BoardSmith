import { ref, shallowRef, type Ref, type ShallowRef } from 'vue';
import { isOriginAllowed } from '../components/GameShellInit.js';
import { applySafeAreaInsets } from '../safe-area.js';
import { seatView } from '../../engine/element/seat-placeholders.js';
import { createOrderBook, type OrderBook, type PendingOrder } from './orderBook.js';
import {
  WORLD_COMMAND_TIMEOUT_MS,
  WORLD_HELLO_TIMEOUT_MS,
  WORLD_HOST_SOURCE,
  WORLD_NARRATION_KEPT,
  WORLD_UI_SOURCE,
  type WorldActionOutcome,
  type WorldPickOutcome,
  type WorldQuoteOutcome,
  type WorldActionOffer,
  type WorldHostMessage,
  type WorldNarration,
  type WorldPhase,
  type WorldPlayer,
  type WorldUiMessage,
} from './worldProtocol.js';

interface Question<T> {
  resolve: (outcome: T) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface WorldHostOptions {
  /** Where a message goes. Defaults to the parent frame. */
  post?: (message: WorldUiMessage) => void;
  /** Origins allowed to talk to this frame. Empty or unset means any, which is
   *  what `boardsmith dev` needs and what a deployed host overrides. */
  trustedOrigins?: string[];
  /**
   * WHERE THIS PAGE WRITES DOWN THE ORDERS IT HAS NOT HEARD BACK ABOUT (#195).
   *
   * Defaults to a book over the browser's own storage. Injectable for the
   * reason the transport is: recovery across a reload is the behaviour, and a
   * test proves it by handing the same book to a second host.
   */
  orders?: OrderBook;
}

export interface WorldHost {
  phase: Ref<WorldPhase>;
  /** This seat's own view: the frame's shared body with its placeholder ids put back (#1326). */
  view: ShallowRef<unknown>;
  seat: Ref<number | null>;
  /**
   * What this seat may do, enumerated by the world over what it can see.
   *
   * `shallowRef` for the reason `view` is one: an offer carries every
   * selection's candidates resolved (#169), so a deep `ref` would install
   * proxies over every candidate of every action on every state push -- a
   * per-frame cost proportional to what the seat may do. It is only ever
   * REPLACED, never mutated in place.
   */
  actions: ShallowRef<readonly WorldActionOffer[]>;
  /**
   * TRUE WHILE THE WORLD ON SCREEN HAS NO OFFERS YET (BoardSmith #244).
   *
   * The view and the offers are two frames, so there is a moment after every
   * committed change where this page knows what the world IS and not yet what
   * it may do in it. `actions` is empty through that moment, and empty is
   * otherwise a real answer -- "this seat may do nothing here". This is the
   * flag that tells the two apart, so a surface can say "working out what you
   * can do" instead of drawing a world with no verbs in it.
   */
  offersPending: Ref<boolean>;
  notice: Ref<string | null>;
  worldName: Ref<string | null>;
  /** How the host says the action panel starts for a player who has not chosen (#1826), if it has. */
  actionPanelSeed: Ref<'open' | 'closed' | undefined>;
  /** Who holds an open connection right now, or `null` when the host has no
   *  live claim. The contract, in full, is on `world_state` in
   *  `worldProtocol.ts`; this is that field, copied and nothing more. */
  presence: Ref<readonly number[] | null>;
  /**
   * WHO THE SEATS ARE, as the host composed them, or empty when it sent
   * nothing. The shell renders seat numbers without it and never derives a name
   * of its own -- the reasoning is on `WorldPlayer` in `worldProtocol.ts`.
   */
  players: ShallowRef<readonly WorldPlayer[]>;
  /**
   * WHAT THE WORLD HAS NARRATED TO THIS SEAT, oldest first
   * (ShufflewickPub #331).
   *
   * The log a world UI renders as lines that scroll past. It APPENDS -- every
   * `world_events` message is news that has not been sent before -- and is
   * bounded at `WORLD_NARRATION_KEPT`, dropping the oldest.
   *
   * IT IS NOT A HISTORY. It starts empty on every mount, holds only what
   * arrived while this frame was listening, and is gone on reload. A game that
   * wants a newcomer to hear what was said before they arrived keeps that in
   * its own state, where it is durable and where the game decides what it
   * costs.
   */
  events: ShallowRef<readonly WorldNarration[]>;
  /**
   * How many lines (events with `text`) the bound on `events` has dropped
   * since this seat's log began: the log's line number of its first line
   * (#1066). It counts only what this page was told, so it reveals nothing
   * about any other seat.
   */
  linesDropped: Ref<number>;
  /** True once the host has sent one frame this UI understood. */
  heardFromHost: Ref<boolean>;
  /** True when the hello window passed with nothing from the host at all. */
  hostSilent: Ref<boolean>;
  /** True while at least one command of this player's is unanswered. */
  acting: Ref<boolean>;
  /**
   * TRUE WHILE THIS PAGE IS ASKING ABOUT AN ORDER IT DID NOT HEAR AN ANSWER TO
   * (#195).
   *
   * A page that reloads mid-order re-sends it, with the same identity, as soon
   * as it is attached and seated. The world answers a committed one from its
   * receipt without running anything again.
   */
  recovering: Ref<boolean>;
  /** What became of a recovered order, in a sentence for the player, or `null`
   *  when there was nothing to recover. */
  recoveryNotice: Ref<string | null>;
  /** Whether an order sent by this page could be recovered after a reload at
   *  all. False in a browser that refuses storage, and the shell says so rather
   *  than implying a safety net that is not there. */
  ordersDurable: boolean;
  act(command: string, args?: Record<string, unknown>): Promise<WorldActionOutcome>;
  /**
   * RE-ASK ONE PICK with the arguments bound so far (ShufflewickPub #378).
   *
   * A world's offer resolves only the first selection's candidates, against
   * nothing bound, and carries every later selection's shape (#1345, #1355). A
   * later selection's list and SHAPE may read an earlier selection's value -- a
   * crew whose size is the chosen ship's cargo hold -- so it is asked here with
   * the answers so far.
   */
  resolvePick(
    action: string,
    selection: string,
    args: Record<string, unknown>,
  ): Promise<WorldPickOutcome>;
  /**
   * WHAT THE DRAFT IN FRONT OF THE PLAYER WOULD COST (#248).
   *
   * The action and every argument as the player has it SO FAR -- a number typed
   * into the panel's field and not yet submitted included -- answered by the
   * game's own `.quote()` as the lines to show them.
   *
   * A QUESTION, like `resolvePick`: no order, nothing to recover, nothing spent.
   * And advisory: the order that follows is validated against whatever the world
   * holds when it arrives, so a quote is what the player was told rather than a
   * price anybody is held to.
   */
  quoteDraft(
    action: string,
    args: Record<string, unknown>,
  ): Promise<WorldQuoteOutcome>;
  /** Install the listener and say hello. */
  start(): void;
  /** Remove the listener and fail everything still outstanding. */
  stop(): void;
  /** The listener itself, so the paths above can be driven without a window. */
  handleMessage(event: MessageEvent): void;
}

/**
 * WHAT A WORLD SEAT IS BUILT FROM (#413): the host's state for one seat and the
 * three questions it answers, without the transport's lifecycle.
 *
 * `useWorldSeat` takes this rather than a whole `WorldHost` so `renderAsSeat`
 * can build a seat from a `TestWorld`: a test has a frame and a world to ask,
 * and no window to listen on.
 */
export type WorldSeatHost = Pick<
  WorldHost,
  | 'phase'
  | 'view'
  | 'seat'
  | 'actions'
  | 'offersPending'
  | 'notice'
  | 'worldName'
  | 'presence'
  | 'players'
  | 'events'
  | 'linesDropped'
  | 'acting'
  | 'act'
  | 'resolvePick'
  | 'quoteDraft'
>;

const DROPPED_BEFORE_ANSWER =
  'The page stopped listening to this world before it answered.';

export function isLogLine(event: WorldNarration): event is WorldNarration & { text: string } {
  return typeof event.text === 'string' && event.text.length > 0;
}

function forgetRequests(requests: Map<string, string>, orderId: string): void {
  for (const [requestId, sentFor] of [...requests]) {
    if (sentFor === orderId) requests.delete(requestId);
  }
}

function answerOf<T extends { readonly ok: boolean }>(
  message: Extract<WorldHostMessage, { type: 'world_pick_result' | 'world_quote_result' }>,
  payload: keyof T & string,
): T {
  const data = message as unknown as Record<string, unknown>;
  const answer: Record<string, unknown> = { ok: data.ok === true };
  for (const key of [payload, 'message', 'code']) {
    if (data[key] !== undefined) answer[key] = data[key];
  }
  return answer as T;
}

function shownBy(
  data: Extract<WorldHostMessage, { type: 'world_state' }>,
): { phase: WorldPhase; view: unknown; notice: string | null } {
  const unreadable = (notice: string) => ({ phase: 'refused' as const, view: null, notice });
  if (!Array.isArray(data.placeholders)) {
    return unreadable(
      "The host sent this seat's view without its placeholder ids, so this page cannot show it. " +
        'Update the host: every world_state frame carries `placeholders`, `[]` when the view holds none.',
    );
  }
  try {
    return { phase: data.phase, view: seatView(data.view, data.placeholders), notice: data.notice };
  } catch (error) {
    return unreadable(`The host sent a view this page cannot read. ${(error as Error).message}`);
  }
}

export function useWorldHost(options: WorldHostOptions = {}): WorldHost {
  const post =
    options.post ?? ((message: WorldUiMessage) => window.parent.postMessage(message, '*'));

  const phase = ref<WorldPhase>('attaching');
  const view = shallowRef<unknown>(null);
  const seat = ref<number | null>(null);
  const actions = shallowRef<readonly WorldActionOffer[]>([]);
  const offersPending = ref(false);
  let stateRevision: number | null = null;
  // Held whether or not it can be shown: the offers frame may arrive before its state frame, and a quiet world never resends (#250).
  let heldOffers: { revision: number; actions: readonly WorldActionOffer[] } | null = null;
  const notice = ref<string | null>(null);
  const worldName = ref<string | null>(null);
  const actionPanelSeed = ref<'open' | 'closed'>();
  const presence = ref<readonly number[] | null>(null);
  const players = shallowRef<readonly WorldPlayer[]>([]);
  const events = shallowRef<readonly WorldNarration[]>([]);
  const linesDropped = ref(0);
  const heardFromHost = ref(false);
  const hostSilent = ref(false);
  const acting = ref(false);
  const recovering = ref(false);
  const recoveryNotice = ref<string | null>(null);
  const orders = options.orders ?? createOrderBook();
  let recovered = false;

  const pending = new Map<
    string,
    {
      resolve: (outcome: WorldActionOutcome) => void;
      timer: ReturnType<typeof setTimeout>;
      orderId: string;
    }
  >();
  const unansweredRequests = new Map<string, string>();
  const picks = new Map<string, Question<WorldPickOutcome>>();
  const quotes = new Map<string, Question<WorldQuoteOutcome>>();
  let sequence = 0;
  let helloTimer: ReturnType<typeof setTimeout> | null = null;

  function settle(
    requestId: string,
    outcome: WorldActionOutcome,
    source: { answered: boolean },
  ): void {
    const orderId = pending.get(requestId)?.orderId ?? unansweredRequests.get(requestId);
    if (orderId === undefined) return;
    if (source.answered) {
      orders.settle(orderId);
      forgetRequests(unansweredRequests, orderId);
    }
    for (const [id, waiting] of [...pending]) {
      if (source.answered ? waiting.orderId !== orderId : id !== requestId) continue;
      pending.delete(id);
      clearTimeout(waiting.timer);
      waiting.resolve(outcome);
    }
    acting.value = pending.size > 0;
  }

  function takeRevision(revision: number, switched: boolean): void {
    if (revision === stateRevision && !switched) return;
    stateRevision = revision;
    if (showHeldOffers()) return;
    actions.value = [];
    offersPending.value = true;
  }

  function forgetTheSeatThatLeft(): void {
    events.value = [];
    linesDropped.value = 0;
    heldOffers = null;
  }

  function takeState(data: Extract<WorldHostMessage, { type: 'world_state' }>): void {
    const shown = shownBy(data);
    heardFromHost.value = true;
    hostSilent.value = false;
    if (helloTimer !== null) {
      clearTimeout(helloTimer);
      helloTimer = null;
    }

    phase.value = shown.phase;
    view.value = shown.view;
    // The first state frame seats the page and is not a switch, or the offers of its own push would be thrown away (#250).
    const switched = seat.value !== null && seat.value !== data.seat;
    seat.value = data.seat;
    if (switched) forgetTheSeatThatLeft();
    takeRevision(data.revision, switched);
    notice.value = shown.notice;
    worldName.value = data.worldName;
    presence.value = data.presence;
    players.value = data.players ?? [];

    if (!recovered && phase.value === 'watching' && data.seat !== null) {
      recovered = true;
      void recover(data.seat);
    }
  }

  function showHeldOffers(): boolean {
    if (heldOffers === null || heldOffers.revision !== stateRevision) return false;
    actions.value = heldOffers.actions;
    offersPending.value = false;
    return true;
  }

  function takeOffers(data: Extract<WorldHostMessage, { type: 'world_offers' }>): void {
    heldOffers = { revision: data.revision, actions: data.actions };
    showHeldOffers();
  }

  async function recover(forSeat: number): Promise<void> {
    const outstanding = orders.pending(forSeat);
    if (outstanding.length === 0) return;
    recovering.value = true;
    const notices: string[] = [];
    try {
      for (const order of outstanding) {
        const outcome = await dispatch(order);
        if (outcome.replayed === true) {
          notices.push(`"${order.action}" had already gone through, so it was not done again.`);
        } else if (!outcome.ok && outcome.message !== undefined) {
          notices.push(outcome.message);
        }
      }
    } finally {
      recovering.value = false;
      recoveryNotice.value = notices.length > 0 ? notices.join(' ') : null;
    }
  }

  function takeNarration(delivery: readonly WorldNarration[]): void {
    const kept = [...events.value, ...delivery];
    const cut = Math.max(0, kept.length - WORLD_NARRATION_KEPT);
    linesDropped.value += kept.slice(0, cut).filter(isLogLine).length;
    events.value = kept.slice(cut);
  }

  function outcomeOf(
    data: Extract<WorldHostMessage, { type: 'world_response' }>,
  ): WorldActionOutcome {
    return {
      ok: data.ok === true,
      ...(data.message === undefined ? {} : { message: data.message }),
      ...(data.code === undefined ? {} : { code: data.code }),
      ...(data.replayed === undefined ? {} : { replayed: data.replayed }),
    };
  }

  function settleQuestion<T>(
    waiting: Map<string, Question<T>>,
    requestId: string,
    outcome: T,
  ): void {
    const asked = waiting.get(requestId);
    if (asked === undefined) return;
    clearTimeout(asked.timer);
    waiting.delete(requestId);
    asked.resolve(outcome);
  }

  function askQuestion<T>(
    waiting: Map<string, Question<T>>,
    prefix: string,
    timedOut: T,
    message: (requestId: string) => WorldUiMessage,
  ): Promise<T> {
    sequence += 1;
    const requestId = `${prefix}-${sequence}`;
    const answered = new Promise<T>((resolve) => {
      const timer = setTimeout(() => {
        if (waiting.delete(requestId)) resolve(timedOut);
      }, WORLD_COMMAND_TIMEOUT_MS);
      waiting.set(requestId, { resolve, timer });
    });
    post(message(requestId));
    return answered;
  }

  function settleAnswer(
    data: Extract<WorldHostMessage, { type: 'world_pick_result' | 'world_quote_result' }>,
  ): void {
    if (data.type === 'world_pick_result') {
      settleQuestion(picks, data.requestId, answerOf<WorldPickOutcome>(data, 'selection'));
      return;
    }
    settleQuestion(quotes, data.requestId, answerOf<WorldQuoteOutcome>(data, 'quote'));
  }

  function fromTheHost(event: MessageEvent): WorldHostMessage | null {
    if (!isOriginAllowed(event.origin, options.trustedOrigins)) return null;
    // Any frame or popup can post here; only the host page may drive the world (#719).
    if (event.source !== window.parent) return null;
    const data = event.data as WorldHostMessage | undefined;
    if (!data || data.source !== WORLD_HOST_SOURCE) return null;
    return data;
  }

  function handleMessage(event: MessageEvent): void {
    const data = fromTheHost(event);
    if (data === null) return;
    if (data.type === 'world_response' || data.type === 'world_pick_result' || data.type === 'world_quote_result') {
      takeAnswer(data);
      return;
    }
    takeNews(data);
  }

  type AnswerMessage = Extract<WorldHostMessage, { type: 'world_response' | 'world_pick_result' | 'world_quote_result' }>;

  function takeAnswer(data: AnswerMessage): void {
    if (data.type === 'world_response') settle(data.requestId, outcomeOf(data), { answered: true });
    else settleAnswer(data);
  }

  function takeNews(data: Exclude<WorldHostMessage, AnswerMessage>): void {
    if (data.type === 'safe_area') applySafeAreaInsets(data);
    else if (data.type === 'init') actionPanelSeed.value = data.actionPanel;
    else if (data.type === 'world_events') takeNarration(data.events);
    else if (data.type === 'world_offers') takeOffers(data);
    else takeState(data);
  }

  // A timeout leaves the order in the book for a reload to ask about; only an answer, taken or refused, strikes it out (#195).
  function dispatch(order: PendingOrder, retried = false): Promise<WorldActionOutcome> {
    sequence += 1;
    const requestId = `wc-${sequence}`;
    const answered = new Promise<WorldActionOutcome>((resolve) => {
      const timer = setTimeout(() => {
        if (!pending.delete(requestId)) return;
        unansweredRequests.set(requestId, order.id);
        if (!retried) {
          void dispatch(order, true).then(resolve);
          return;
        }
        acting.value = pending.size > 0;
        resolve({
          ok: false,
          message:
            `The world did not answer "${order.action}", even when asked again. ` +
            (orders.durable
              ? 'Reload the page to check: it will ask about this same order, so it cannot happen twice.'
              : 'This browser is not keeping a record of it, so a reload cannot check. Look at the ' +
                'world before pressing again.'),
        });
      }, WORLD_COMMAND_TIMEOUT_MS);
      pending.set(requestId, { resolve, timer, orderId: order.id });
    });
    acting.value = true;
    post({
      source: WORLD_UI_SOURCE,
      type: 'world_command',
      requestId,
      order: { id: order.id, at: order.at },
      action: order.action,
      args: order.args,
    });
    return answered;
  }

  function resolvePick(
    action: string,
    selection: string,
    args: Record<string, unknown>,
  ): Promise<WorldPickOutcome> {
    return askQuestion(
      picks,
      'wp',
      {
        ok: false,
        message:
          `The world did not answer what "${selection}" may be. Nothing has been sent, so ` +
          'nothing has happened; try the action again.',
      },
      (requestId) => ({
        source: WORLD_UI_SOURCE,
        type: 'world_pick',
        requestId,
        action,
        selection,
        args: JSON.parse(JSON.stringify(args)) as Record<string, unknown>,
      }),
    );
  }

  function quoteDraft(
    action: string,
    args: Record<string, unknown>,
  ): Promise<WorldQuoteOutcome> {
    return askQuestion(
      quotes,
      'wq',
      {
        ok: false,
        message:
          `The world did not say what "${action}" would cost. Nothing has been sent, so nothing ` +
          'has happened.',
      },
      (requestId) => ({
        source: WORLD_UI_SOURCE,
        type: 'world_quote',
        requestId,
        action,
        args: JSON.parse(JSON.stringify(args)) as Record<string, unknown>,
      }),
    );
  }

  async function act(
    command: string,
    args: Record<string, unknown> = {},
  ): Promise<WorldActionOutcome> {
    // orders.open writes the order down before dispatch sends it, so the world never commits an order this page cannot name (#195).
    if (seat.value === null) {
      return {
        ok: false,
        message: 'This page has not been given a seat in this world yet. Wait for it to load, then try again.',
      };
    }
    return await dispatch(orders.open(seat.value, command, args ?? {}));
  }

  function start(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('message', handleMessage);
    }
    helloTimer = setTimeout(() => {
      helloTimer = null;
      if (!heardFromHost.value) hostSilent.value = true;
    }, WORLD_HELLO_TIMEOUT_MS);
    // The frame often mounts after the host already holds a view, and a quiet world would otherwise never push one.
    post({ source: WORLD_UI_SOURCE, type: 'world_ready' });
  }

  function stop(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('message', handleMessage);
    }
    if (helloTimer !== null) {
      clearTimeout(helloTimer);
      helloTimer = null;
    }
    for (const requestId of [...pending.keys()]) {
      settle(requestId, { ok: false, message: DROPPED_BEFORE_ANSWER }, { answered: false });
    }
    unansweredRequests.clear();
    for (const outstanding of [picks, quotes]) {
      for (const [requestId, waiting] of [...outstanding]) {
        clearTimeout(waiting.timer);
        outstanding.delete(requestId);
        waiting.resolve({ ok: false, message: DROPPED_BEFORE_ANSWER });
      }
    }
  }

  return {
    phase,
    view,
    seat,
    actions,
    offersPending,
    notice,
    worldName,
    actionPanelSeed,
    presence,
    players,
    events,
    linesDropped,
    heardFromHost,
    hostSilent,
    acting,
    recovering,
    recoveryNotice,
    ordersDurable: orders.durable,
    act,
    resolvePick,
    quoteDraft,
    start,
    stop,
    handleMessage,
  };
}
