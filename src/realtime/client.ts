import { stateChecksum } from './checksum.js';
import { runStep, startState, type InputValue, type RealtimeGame, type StepRecord } from './game.js';
import {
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
} from './protocol.js';

/** How long the page waits before each try to reach the relay again after losing it; after the last it stops. */
export const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000] as const;

export interface RealtimeView<State> {
  /** The state before the last step ran. */
  readonly previous: State;
  readonly current: State;
  /** How far from `previous` to `current` to draw: 0 just after a step runs, 1 once a whole step has passed, and 1 while no steps come. */
  readonly alpha: number;
  readonly seat: number | null;
  readonly seats: number;
  /** "paused" while a player has paused the match or the relay is putting pages back in step; "reconnecting" while the page has lost the relay. */
  readonly status: 'playing' | 'paused' | 'reconnecting';
  readonly stepsPerSecond: number;
}

export interface RealtimeClientOptions<State, Input extends InputValue> {
  readonly game: RealtimeGame<State, Input>;
  /** The input this page's player holds now, or null for none. Read once for each step the relay sends. */
  readInput(): Input | null;
  /** Called every animation frame with the latest state, after any steps that arrived since the last frame have run. */
  draw(view: RealtimeView<State>): void;
  /** Called once if the game stops on its own: the relay refused the page or could not be reached again, or a step or draw threw. Show the player why. */
  stopped(error: Error): void;
  /**
   * Opens a socket to the relay, called again for every try to reconnect so each can be authorised afresh. Throw to
   * stop the game with that error. Without it, the page opens the relay at `REALTIME_RELAY_PATH` on its own host.
   */
  connect?(): WebSocket | Promise<WebSocket>;
}

export interface RealtimeClient {
  stop(): void;
  /** Ask the relay to pause, resume or change speed. Every page hears the result as the relay's new status. */
  control(command: ControlCommand): void;
}

interface Match<State, Input extends InputValue> extends MatchIdentity {
  seat: number | null;
  status: RelayStatus;
  // The state a capture plays again from: the setup (step -1) or the last snapshot state this page installed.
  base: { readonly step: number; readonly state: State };
  // Every step after the base; those from `played` on run at the next frame.
  steps: StepRecord<Input>[];
  played: number;
  previous: State;
  current: State;
  checksum: number | null;
  steppedAt: number | null;
}

function sameOriginRelay(): WebSocket {
  const url = new URL(REALTIME_RELAY_PATH, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url);
}

const heldOf = (match: Match<unknown, InputValue>): HeldState | null =>
  match.checksum === null ? null : { step: match.played - 1, checksum: match.checksum };

/**
 * Join the relay, run each step it sends and draw every frame. Steps that arrive while the page cannot draw (a
 * background tab, a slow phone) run together before the next frame, which draws once. When the relay goes away the
 * page keeps its state and reconnects, telling the relay which state it holds.
 */
export function startRealtime<State, Input extends InputValue>(options: RealtimeClientOptions<State, Input>): RealtimeClient {
  const connect = options.connect ?? sameOriginRelay;
  let socket: WebSocket | null = null;
  // Snapshots installed on this connection: none until the first, and 0 again once it closes.
  let snapshots = 0;
  let tries = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let match: Match<State, Input> | null = null;
  let running = true;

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
      match: match === null ? null : { id: match.id, seed: match.seed, seats: match.seats },
      seat: match?.seat ?? null,
      held: match === null ? null : heldOf(match),
    });

  const takeStep = (held: Match<State, Input>, { index, step }: Extract<RelayMessage<Input>, { type: 'step' }>) => {
    const expected = held.base.step + 1 + held.steps.length;
    if (snapshots === 0 || index !== expected) {
      throw new Error(`The relay sent step ${index}, but this page expected ${snapshots > 0 ? `step ${expected}` : 'a snapshot of the match'} next.`);
    }
    held.steps.push(step);
    const input = held.seat === null ? null : options.readInput();
    if (input !== null) send({ type: 'input', step: index + INPUT_DELAY_STEPS, input });
  };

  const receive = (message: RelayMessage<Input>) => {
    if (message.type === 'refused') throw new Error(message.reason);
    if (message.type === 'snapshot') {
      match = installed(options.game, match, message);
      snapshots += 1;
      tries = 0;
      return;
    }
    if (match === null) throw new Error(`The relay sent a ${message.type} message before a snapshot of the match.`);
    if (message.type === 'capture') send({ type: 'state', step: message.step, state: stateAfter(options.game, match, message.step) });
    else if (message.type === 'status') match.status = message.status;
    else takeStep(match, message);
  };

  const lost = () => {
    snapshots = 0;
    socket = null;
    // Steps received but not played come again after the state this page says it holds.
    if (match !== null) match.steps.length = match.played - match.base.step - 1;
    if (tries === RECONNECT_DELAYS_MS.length) {
      fail(new Error(`Lost the relay and could not reach it again after ${tries} tries, so this game has stopped. Reload the page to rejoin.`));
      return;
    }
    retry = setTimeout(reopen, RECONNECT_DELAYS_MS[tries]);
    tries += 1;
  };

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
      else opened.then(adopt, fail);
    } catch (error) {
      fail(error);
    }
  };
  reopen();

  const frame = guarded((now: number) => {
    if (!running) return;
    if (match !== null) {
      const from = match.played;
      const connected = snapshots > 0;
      if (connected) catchUp(options.game, match, now, (checksums) => send({ type: 'checksums', snapshot: snapshots, from, checksums }));
      const still = !connected || match.status.paused || match.steppedAt === null;
      const alpha = still ? 1 : Math.min(1, ((now - match.steppedAt!) * match.status.stepsPerSecond) / 1000);
      const status = connected ? (match.status.paused ? 'paused' : 'playing') : 'reconnecting';
      options.draw({ previous: match.previous, current: match.current, alpha, seat: match.seat, seats: match.seats, status, stepsPerSecond: match.status.stepsPerSecond });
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

function installed<State, Input extends InputValue>(game: RealtimeGame<State, Input>, held: Match<State, Input> | null, snapshot: Snapshot<Input>): Match<State, Input> {
  const { match, base } = snapshot;
  if (base.from === 'setup') return fresh(snapshot, -1, startState(game, match), null);
  if (base.from === 'held') return kept(held, snapshot, base);
  const problem = snapshotStateProblem(base, base.state);
  if (problem !== null) throw new Error(`The relay sent a snapshot this page cannot install: ${problem}.`);
  return fresh(snapshot, base.step, base.state as State, base.checksum);
}

function fresh<State, Input extends InputValue>(
  { match, seat, status, steps }: Snapshot<Input>,
  step: number,
  state: State,
  checksum: number | null,
): Match<State, Input> {
  return { ...match, seat, status, base: { step, state }, steps: [...steps], played: step + 1, previous: state, current: state, checksum, steppedAt: null };
}

function kept<State, Input extends InputValue>(held: Match<State, Input> | null, { match, seat, status, steps }: Snapshot<Input>, base: HeldState): Match<State, Input> {
  const holds = held === null || held.id !== match.id ? null : heldOf(held);
  if (holds === null || holds.step !== base.step || holds.checksum !== base.checksum) {
    throw new Error(
      `The relay told this page to keep its state after step ${base.step} of match ${match.id}, ` +
        `but it holds ${holds === null ? 'no state of that match' : `its state after step ${holds.step}`}.`,
    );
  }
  return { ...held!, seat, status, steps: [...held!.steps, ...steps] };
}

function catchUp<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  match: Match<State, Input>,
  now: number,
  ran: (checksums: number[]) => void,
): void {
  const received = match.base.step + 1 + match.steps.length;
  if (match.played === received) return;
  const checksums: number[] = [];
  for (; match.played < received; match.played += 1) {
    match.previous = match.current;
    match.current = runStep(game, match, match.current, match.steps[match.played - match.base.step - 1], match.played);
    match.checksum = stateChecksum(match.current);
    checksums.push(match.checksum);
  }
  match.steppedAt = now;
  ran(checksums);
}

// Played again from the base rather than kept, so a page holds no old states, and a page whose game is not
// deterministic shows it by reaching a different state than it had live.
function stateAfter<State, Input extends InputValue>(game: RealtimeGame<State, Input>, match: Match<State, Input>, step: number): State {
  if (step < match.base.step || step >= match.played) {
    const holds = match.played === 0 ? 'has not played a step yet' : `holds only its states after steps ${Math.max(match.base.step, 0)} to ${match.played - 1}`;
    throw new Error(`The relay asked for this page's state after step ${step}, but this page ${holds}.`);
  }
  let state = match.base.state;
  for (let index = match.base.step + 1; index <= step; index += 1) state = runStep(game, match, state, match.steps[index - match.base.step - 1], index);
  return state;
}
