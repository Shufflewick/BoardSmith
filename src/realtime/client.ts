import { stateChecksum } from './checksum.js';
import { outcomeOf, runStep, startState, type InputValue, type RealtimeGame, type RealtimeOutcome, type StepRecord } from './game.js';
import {
  baseStep,
  INPUT_DELAY_STEPS,
  parseRelayMessage,
  REALTIME_PROTOCOL_VERSION,
  REALTIME_RELAY_PATH,
  snapshotStateProblem,
  type ControlCommand,
  type HeldState,
  type MatchIdentity,
  type PageMessage,
  type RelayMessage,
  type RelayStatus,
  type SnapshotBase,
} from './protocol.js';
import type { FromHost, SeatNames } from '../ui/host/format.js';
import { joinHost, requestIds, type Host } from '../ui/host/join.js';
import { namesBySeat } from '../ui/seat-display.js';

/** How long the page waits before each try to reach the relay again after losing it; after the last it keeps trying at the last. */
export const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000] as const;
/** How long a page under a host waits for the host to answer a request for the relay's address; a request left unanswered counts as a failed try. */
export const RELAY_ADDRESS_TIMEOUT_MS = 10_000;
/** How many steps of a capture the page plays before letting the browser draw and handle input again. */
export const CAPTURE_BATCH_STEPS = 500;

export interface RealtimeView<State> {
  /** The state before the last step ran. */
  readonly previous: State;
  readonly current: State;
  /** How far from `previous` to `current` to draw: 0 just after a step runs, 1 once a whole step has passed, and 1 while no steps come. */
  readonly alpha: number;
  readonly seat: number | null;
  readonly seats: number;
  /** Each seat's player name, seat 1 first, as the page's host names them, with the seat for players who share one or are called "You"; "Seat N" for a seat it does not name. */
  readonly names: readonly string[];
  /** The seats bots played on the last step, in seat order. A page whose own seat is among them sends no input. */
  readonly bots: readonly number[];
  /** "paused" while a player has paused the match or the relay is putting pages back in step; "reconnecting" while the page has lost the relay. */
  readonly status: 'playing' | 'paused' | 'reconnecting';
  readonly stepsPerSecond: number;
  /** Null while the match plays, or how it ended, from `current`. */
  readonly outcome: RealtimeOutcome | null;
}

export interface RealtimeClientOptions<State, Input extends InputValue> {
  readonly game: RealtimeGame<State, Input>;
  /** The input this page's player holds now, or null for none. Read once for each step the relay sends. */
  readInput(): Input | null;
  /** Called every animation frame with the latest state, after any steps that arrived since the last frame have run. */
  draw(view: RealtimeView<State>): void;
  /** Called once if the game stops on its own: the relay or connect refused the page, or a step or draw threw. Show the player why. */
  stopped(error: Error): void;
  /**
   * Opens a socket to the relay, called again for every try to reconnect so each can be authorised afresh. Throw to
   * stop the game with that error. Without it, the page asks `host` for the relay's address, or with no host that
   * answers opens the relay at `REALTIME_RELAY_PATH` on its own origin.
   */
  connect?(): WebSocket | Promise<WebSocket>;
  /** The page that frames this one, from `joinRealtimeHost`, which also hears how the game ends; null when none does. */
  readonly host: RealtimeHost | null;
}

export interface RealtimeClient {
  stop(): void;
  /** Ask the relay to pause, resume or change speed. Every page hears the result as the relay's new status. */
  control(command: ControlCommand): void;
}

interface Match<State, Input extends InputValue> extends MatchIdentity {
  seat: number | null;
  names: readonly string[];
  status: RelayStatus;
  // Steps received but not yet played, from step `played` on. Each is dropped once played, since a capture carries its own.
  queue: StepRecord<Input>[];
  played: number;
  previous: State;
  current: State;
  checksum: number | null;
  bots: readonly number[];
  steppedAt: number | null;
  outcome: RealtimeOutcome | null;
}

function sameOriginRelay(): string {
  const url = new URL(REALTIME_RELAY_PATH, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

type RelayAddress = Pick<Extract<FromHost, { type: 'relay_address' }>, 'url' | 'names'>;

/** The page that frames a real-time page. */
export interface RealtimeHost extends Host {
  /** The relay's address for one try: null when the host could not give one or did not answer the request in time, which counts as a failed try, and the relay on this page's own origin while the window that frames it is no host. Rejects with the host's reason when it refuses the page. */
  relay(): Promise<RelayAddress | null>;
}

/** Tell the page that frames this one that it is ready, and hear what it sends besides relay addresses. Null on a page nothing frames. */
export function joinRealtimeHost(hear: (message: FromHost) => void): RealtimeHost | null {
  const nextId = requestIds();
  const asked = new Map<string, { readonly resolve: (address: RelayAddress | null) => void; readonly reject: (refused: Error) => void }>();
  const host = joinHost((message) => {
    if (message.type !== 'relay_address' && message.type !== 'unreachable' && message.type !== 'answer') return hear(message);
    const request = asked.get(message.requestId);
    if (message.type === 'relay_address') request?.resolve(message);
    else if (message.type === 'unreachable') request?.resolve(null);
    else if (!message.result.ok) request?.reject(new Error(message.result.reason));
  });
  if (host === null) return null;
  let answered = false;
  // A window that says nothing in this time is no host, such as a preview pane or a page that embeds the game.
  const hostKnown = Promise.race([
    host.answered.then(() => {
      answered = true;
    }),
    new Promise<void>((resolve) => {
      setTimeout(resolve, RELAY_ADDRESS_TIMEOUT_MS);
    }),
  ]);
  return {
    ...host,
    async relay() {
      await hostKnown;
      if (!answered) return { url: sameOriginRelay() };
      const requestId = nextId();
      let late: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise<RelayAddress | null>((resolve, reject) => {
          asked.set(requestId, { resolve, reject });
          late = setTimeout(() => resolve(null), RELAY_ADDRESS_TIMEOUT_MS);
          host.post({ type: 'relay_request', requestId });
        });
      } finally {
        clearTimeout(late);
        asked.delete(requestId);
      }
    },
  };
}

const heldOf = (match: Match<unknown, InputValue>): HeldState | null =>
  match.checksum === null ? null : { step: match.played - 1, checksum: match.checksum };

/**
 * Join the relay, run each step it sends and draw every frame. Steps that arrive while the page cannot draw (a
 * background tab, a slow phone) run together before the next frame, which draws once. When the relay goes away the
 * page keeps its state and reconnects, telling the relay which state it holds.
 */
export function startRealtime<State, Input extends InputValue>(options: RealtimeClientOptions<State, Input>): RealtimeClient {
  const { host } = options;
  // The names the host gave with the address the current socket opened, for the snapshot that socket brings.
  let hostNames: SeatNames | null = null;
  const hostRelay = async ({ relay }: RealtimeHost): Promise<WebSocket | null> => {
    const answer = await relay();
    // A page that stopped leaves its one-time address unused.
    if (answer === null || !running) return null;
    hostNames = answer.names ?? null;
    return new WebSocket(answer.url);
  };
  const connect: () => WebSocket | Promise<WebSocket | null> = options.connect ?? (host === null ? () => new WebSocket(sameOriginRelay()) : () => hostRelay(host));
  let socket: WebSocket | null = null;
  // Snapshots installed on this connection: none until the first, and 0 again once it closes.
  let snapshots = 0;
  let tries = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let match: Match<State, Input> | null = null;
  let running = true;
  // The outcome last told to the host, so it hears each outcome once per snapshot installed.
  let announced: string | null = null;

  const send = (message: PageMessage<Input>) => socket!.send(JSON.stringify(message));
  const fail = (error: unknown) => {
    if (!running) return;
    running = false;
    end();
    options.stopped(error instanceof Error ? error : new Error(String(error)));
  };
  const end = () => {
    if (retry !== null) clearTimeout(retry);
    socket?.close();
    window.removeEventListener('online', nudged);
    window.removeEventListener('pageshow', nudged);
    document.removeEventListener('visibilitychange', nudged);
  };
  const guarded = <Args extends unknown[]>(run: (...args: Args) => void) => (...args: Args) => {
    try {
      run(...args);
    } catch (error) {
      fail(error);
    }
  };

  const hello = () =>
    send({
      type: 'hello',
      version: REALTIME_PROTOCOL_VERSION,
      match: match === null ? null : { id: match.id, seed: match.seed, seats: match.seats, scenario: match.scenario },
      seat: match?.seat ?? null,
      held: match === null ? null : heldOf(match),
    });

  const takeStep = (held: Match<State, Input>, { index, step }: Extract<RelayMessage<Input>, { type: 'step' }>) => {
    const expected = held.played + held.queue.length;
    if (snapshots === 0 || index !== expected) {
      throw new Error(`The relay sent step ${index}, but this page expected ${snapshots > 0 ? `step ${expected}` : 'a snapshot of the match'} next.`);
    }
    held.queue.push(step);
    // The relay drops a bot seat's input, and the step that hands the seat back arrives before any it would apply to.
    const input = held.seat === null || step.bots?.includes(held.seat) ? null : options.readInput();
    if (input !== null) send({ type: 'input', step: index + INPUT_DELAY_STEPS, input });
  };

  const receive = (message: RelayMessage<Input>) => {
    if (message.type === 'refused') throw new Error(message.reason);
    if (message.type === 'snapshot') {
      match = installed(options.game, match, message, hostNames);
      announced = null;
      snapshots += 1;
      tries = 0;
      return;
    }
    if (match === null) throw new Error(`The relay sent a ${message.type} message before a snapshot of the match.`);
    if (message.type === 'capture') capture(match, message);
    else if (message.type === 'status') match.status = message.status;
    else takeStep(match, message);
  };

  // Played again in batches, so a capture late in a long match does not freeze the page; dropped if its connection closes.
  const capture = (held: Match<State, Input>, { step, base, steps }: Extract<RelayMessage<Input>, { type: 'capture' }>) => {
    const asked = socket;
    let state = baseState(options.game, held, held, base, 'capture');
    let played = 0;
    const batch = guarded(() => {
      if (!running || socket !== asked) return;
      const until = Math.min(steps.length, played + CAPTURE_BATCH_STEPS);
      for (; played < until; played += 1) state = runStep(options.game, held, state, steps[played], baseStep(base) + 1 + played);
      if (played < steps.length) setTimeout(batch, 0);
      else send({ type: 'state', step, state });
    });
    batch();
  };

  const lost = () => {
    snapshots = 0;
    socket = null;
    // Steps received but not played come again after the state this page says it holds.
    if (match !== null) match.queue.length = 0;
    retry = setTimeout(reopen, RECONNECT_DELAYS_MS[Math.min(tries, RECONNECT_DELAYS_MS.length - 1)]);
    tries += 1;
  };
  // A phone page comes back from the background or the network before a waiting try is due, so it tries at once.
  const nudged = (event: Event) => {
    if (document.visibilityState !== 'visible') return;
    if (event.type === 'pageshow' && !(event as PageTransitionEvent).persisted) return;
    tries = 0;
    if (retry === null) return;
    clearTimeout(retry);
    reopen();
  };
  window.addEventListener('online', nudged);
  window.addEventListener('pageshow', nudged);
  document.addEventListener('visibilitychange', nudged);

  const heard = guarded((event: MessageEvent) => receive(parseRelayMessage(String(event.data)) as RelayMessage<Input>));
  const listen = (opened: WebSocket) => {
    socket = opened;
    // A socket this page has given up on may still close or deliver late; only the current one counts.
    const current = <Args extends unknown[]>(run: (...args: Args) => void) => (...args: Args) => {
      if (running && socket === opened) run(...args);
    };
    opened.addEventListener('message', current(heard));
    opened.addEventListener('close', current(guarded(lost)));
    if (opened.readyState === WebSocket.OPEN) hello();
    else if (opened.readyState === WebSocket.CONNECTING) opened.addEventListener('open', current(guarded(hello)));
    // Closed before this page could listen, as a socket the platform authorised slowly can be: it fires no close now.
    else lost();
  };

  const adopt = (opened: WebSocket) => {
    if (running) listen(opened);
    else opened.close();
  };
  // A socket the platform hands over at once is listened to at once, so no message can arrive before the listeners.
  const reopen = () => {
    retry = null;
    try {
      const opened = connect();
      if (opened instanceof WebSocket) adopt(opened);
      else opened.then((answered) => (answered !== null ? adopt(answered) : running && lost()), fail);
    } catch (error) {
      fail(error);
    }
  };
  reopen();

  const announce = (outcome: RealtimeOutcome | null) => {
    const said = outcome === null ? null : JSON.stringify(outcome);
    if (said === announced || host === null) return;
    announced = said;
    if (outcome !== null) host.post({ type: 'game_over', ending: outcome });
  };

  const frame = guarded((now: number) => {
    if (!running) return;
    if (match !== null) {
      const from = match.played;
      const connected = snapshots > 0;
      if (connected) catchUp(options.game, match, now, (checksums) => send({ type: 'checksums', snapshot: snapshots, from, checksums }));
      announce(match.outcome);
      const still = !connected || match.status.paused || match.steppedAt === null;
      const alpha = still ? 1 : Math.min(1, ((now - match.steppedAt!) * match.status.stepsPerSecond) / 1000);
      const status = connected ? (match.status.paused ? 'paused' : 'playing') : 'reconnecting';
      const { previous, current, seat, seats, names, bots, outcome } = match;
      options.draw({ previous, current, alpha, seat, seats, names, bots, status, stepsPerSecond: match.status.stepsPerSecond, outcome });
    }
    requestAnimationFrame(frame);
  });
  requestAnimationFrame(frame);

  return {
    stop() {
      running = false;
      end();
    },
    control(command) {
      if (snapshots === 0) throw new Error(`Cannot ${command.command === 'speed' ? 'change the speed' : command.command} while the page is not connected to the relay.`);
      send({ type: 'control', ...command });
    },
  };
}

type Snapshot<Input extends InputValue> = Extract<RelayMessage<Input>, { type: 'snapshot' }>;

function installed<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  held: Match<State, Input> | null,
  snapshot: Snapshot<Input>,
  hostNames: SeatNames | null,
): Match<State, Input> {
  const { match, seat, status, base, steps } = snapshot;
  const state = baseState(game, held, match, base, 'snapshot');
  const names = seatNames(match, hostNames);
  if (base.from === 'held') return { ...held!, seat, names, status, queue: [...steps] };
  const step = baseStep(base);
  return {
    ...match,
    seat,
    names,
    status,
    queue: [...steps],
    played: step + 1,
    previous: state,
    current: state,
    checksum: base.from === 'setup' ? null : base.checksum,
    bots: [],
    steppedAt: null,
    outcome: outcomeOf(game, match, state),
  };
}

function seatNames(match: MatchIdentity, named: SeatNames | null): readonly string[] {
  if (named !== null && named.length !== match.seats) {
    throw new Error(
      `The host gave names for ${named.length} seats, but match ${match.id} has ${match.seats}. A host names every seat of the match, in seat order, or none.`,
    );
  }
  const names = namesBySeat((named ?? []).flatMap((name, index) => (name === null ? [] : [{ seat: index + 1, name }])));
  return Array.from({ length: match.seats }, (_, index) => names.get(index + 1) ?? `Seat ${index + 1}`);
}

const BASE_WORDING = {
  snapshot: { held: 'told this page to keep', state: 'a snapshot this page cannot install' },
  capture: { held: 'asked this page for', state: 'a capture this page cannot play from' },
} as const;

// The state a snapshot or capture starts from, checked against what the page holds or the checksum the relay sent.
function baseState<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  held: Match<State, Input> | null,
  match: MatchIdentity,
  base: SnapshotBase,
  from: keyof typeof BASE_WORDING,
): State {
  if (base.from === 'setup') return startState(game, match);
  if (base.from === 'held') return heldState(held, match, base, BASE_WORDING[from].held);
  const problem = snapshotStateProblem(base, base.state);
  if (problem !== null) throw new Error(`The relay sent ${BASE_WORDING[from].state}: ${problem}.`);
  return base.state as State;
}

function heldState<State>(held: Match<State, InputValue> | null, match: MatchIdentity, base: HeldState, told: string): State {
  const holds = held === null || held.id !== match.id ? null : heldOf(held);
  if (holds === null || holds.step !== base.step || holds.checksum !== base.checksum) {
    throw new Error(
      `The relay ${told} its state after step ${base.step} of match ${match.id}, ` +
        `but it holds ${holds === null ? 'no state of that match' : `its state after step ${holds.step}`}.`,
    );
  }
  return held!.current;
}

function catchUp<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  match: Match<State, Input>,
  now: number,
  ran: (checksums: number[]) => void,
): void {
  if (match.queue.length === 0) return;
  const checksums: number[] = [];
  for (const step of match.queue.splice(0)) {
    match.previous = match.current;
    match.current = runStep(game, match, match.current, step, match.played);
    match.played += 1;
    match.checksum = stateChecksum(match.current);
    match.bots = step.bots ?? [];
    checksums.push(match.checksum);
  }
  match.steppedAt = now;
  match.outcome = outcomeOf(game, match, match.current);
  ran(checksums);
}
