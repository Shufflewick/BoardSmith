import { runStep, startState, type InputValue, type RealtimeGame, type RealtimeMatch, type StepRecord } from './game.js';

export const STEPS_PER_SECOND = 20;
export const STEP_MS = 1000 / STEPS_PER_SECOND;
/** Steps between a page reading its held input and the step that input applies to: about 100 ms at 20 steps a second. */
export const INPUT_DELAY_STEPS = 2;
/** The path on the game page's own host where the client runtime finds its relay. */
export const REALTIME_RELAY_PATH = '/__boardsmith/realtime';

/** What the relay sends a page: first where the match stands, then each step as the relay's clock plays it. */
export type RelayMessage<Input extends InputValue> =
  | {
      readonly type: 'start';
      readonly seed: string;
      readonly seats: number;
      /** The seat this page plays, or null for a page that only watches. */
      readonly seat: number | null;
      /** Every step played so far, which the page runs before it draws. */
      readonly steps: readonly StepRecord<Input>[];
    }
  | { readonly type: 'step'; readonly index: number; readonly step: StepRecord<Input> };

/** What a seated page sends the relay. A step the relay has already played applies at its next step instead. */
export interface InputMessage<Input extends InputValue> {
  readonly type: 'input';
  readonly step: number;
  readonly input: Input;
}

export interface RealtimeView<State> {
  /** The state before the last step ran. */
  readonly previous: State;
  readonly current: State;
  /** How far from `previous` to `current` to draw: 0 just after a step runs, 1 once a whole step has passed. */
  readonly alpha: number;
  readonly seat: number | null;
  readonly seats: number;
}

export interface RealtimeClientOptions<State, Input extends InputValue> {
  readonly game: RealtimeGame<State, Input>;
  /** The input this page's player holds now, or null for none. Read once for each step the relay sends. */
  readInput(): Input | null;
  /** Called every animation frame with the latest state, after any steps that arrived since the last frame have run. */
  draw(view: RealtimeView<State>): void;
  /** Called once if the game stops on its own: the relay closed, or a step or draw threw. Show the player why. */
  stopped(error: Error): void;
}

interface Match<State, Input extends InputValue> extends RealtimeMatch {
  readonly seat: number | null;
  // Steps arrived but not yet run; they run at the next frame.
  pending: StepRecord<Input>[];
  played: number;
  previous: State;
  current: State;
  steppedAt: number | null;
}

/**
 * Join the relay, run each step it sends and draw every frame. Steps that arrive while the page
 * cannot draw (a background tab, a slow phone) run together before the next frame, which draws once.
 */
export function startRealtime<State, Input extends InputValue>(options: RealtimeClientOptions<State, Input>): { stop(): void } {
  const url = new URL(REALTIME_RELAY_PATH, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  let match: Match<State, Input> | null = null;
  let running = true;

  const send = (message: InputMessage<Input>) => socket.send(JSON.stringify(message));
  const fail = (error: unknown) => {
    if (!running) return;
    running = false;
    socket.close();
    options.stopped(error instanceof Error ? error : new Error(String(error)));
  };
  const guarded = <Args extends unknown[]>(run: (...args: Args) => void) => (...args: Args) => {
    try {
      run(...args);
    } catch (error) {
      fail(error);
    }
  };

  socket.addEventListener('message', guarded((event: MessageEvent) => {
    const message = JSON.parse(String(event.data)) as RelayMessage<Input>;
    if (message.type === 'start') {
      const state = startState(options.game, message);
      match = { seed: message.seed, seats: message.seats, seat: message.seat, pending: [...message.steps], played: 0, previous: state, current: state, steppedAt: null };
      return;
    }
    if (match === null) throw new Error(`The relay sent step ${message.index} before saying where the match stands.`);
    const expected = match.played + match.pending.length;
    if (message.index !== expected) {
      throw new Error(`The relay sent step ${message.index}, but this page expected step ${expected} next.`);
    }
    match.pending.push(message.step);
    const input = match.seat === null ? null : options.readInput();
    if (input !== null) send({ type: 'input', step: message.index + INPUT_DELAY_STEPS, input });
  }));

  socket.addEventListener('close', () => fail(new Error('The relay closed the connection, so this game has stopped. Reload the page to rejoin.')));

  const frame = guarded((now: number) => {
    if (!running) return;
    if (match !== null) {
      catchUp(options.game, match, now);
      const alpha = match.steppedAt === null ? 1 : Math.min(1, (now - match.steppedAt) / STEP_MS);
      options.draw({ previous: match.previous, current: match.current, alpha, seat: match.seat, seats: match.seats });
    }
    requestAnimationFrame(frame);
  });
  requestAnimationFrame(frame);

  return {
    stop() {
      running = false;
      socket.close();
    },
  };
}

function catchUp<State, Input extends InputValue>(game: RealtimeGame<State, Input>, match: Match<State, Input>, now: number): void {
  if (match.pending.length === 0) return;
  for (const record of match.pending) {
    match.previous = match.current;
    match.current = runStep(game, match, match.current, record, match.played);
    match.played += 1;
  }
  match.pending = [];
  match.steppedAt = now;
}
