import { stateChecksum } from './checksum.js';
import { runStep, startState, type InputValue, type RealtimeGame, type RealtimeMatch, type StepRecord } from './game.js';

export const STEPS_PER_SECOND = 20;
export const STEP_MS = 1000 / STEPS_PER_SECOND;
/** Steps between a page reading its held input and the step that input applies to: about 100 ms at 20 steps a second. */
export const INPUT_DELAY_STEPS = 2;
/** The path on the game page's own host where the client runtime finds its relay. */
export const REALTIME_RELAY_PATH = '/__boardsmith/realtime';

/**
 * What the relay sends a page: first where the match stands, then each step as the relay's clock plays it.
 * When pages' checksums disagree, the relay asks each for its state after the first step they disagree on.
 */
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
  | { readonly type: 'step'; readonly index: number; readonly step: StepRecord<Input> }
  | { readonly type: 'capture'; readonly step: number };

/** What a page sends the relay. */
export type PageMessage<Input extends InputValue> =
  /** A seated page's input. One for a step the relay has already played applies at its next step instead. */
  | { readonly type: 'input'; readonly step: number; readonly input: Input }
  /** The checksum of this page's state after each step it ran this frame, the first after step `from`. */
  | { readonly type: 'checksums'; readonly from: number; readonly checksums: readonly number[] }
  /** This page's state after `step`, answering the relay's capture. */
  | { readonly type: 'state'; readonly step: number; readonly state: unknown };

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
  // Every step the relay has sent; those from `played` on run at the next frame.
  readonly steps: StepRecord<Input>[];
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

  const send = (message: PageMessage<Input>) => socket.send(JSON.stringify(message));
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
      match = { seed: message.seed, seats: message.seats, seat: message.seat, steps: [...message.steps], played: 0, previous: state, current: state, steppedAt: null };
      return;
    }
    if (match === null) throw new Error(`The relay sent a ${message.type} message before saying where the match stands.`);
    if (message.type === 'capture') {
      send({ type: 'state', step: message.step, state: stateAfter(options.game, match, message.step) });
      return;
    }
    if (message.index !== match.steps.length) {
      throw new Error(`The relay sent step ${message.index}, but this page expected step ${match.steps.length} next.`);
    }
    match.steps.push(message.step);
    const input = match.seat === null ? null : options.readInput();
    if (input !== null) send({ type: 'input', step: message.index + INPUT_DELAY_STEPS, input });
  }));

  socket.addEventListener('close', () => fail(new Error('The relay closed the connection, so this game has stopped. Reload the page to rejoin.')));

  const frame = guarded((now: number) => {
    if (!running) return;
    if (match !== null) {
      const from = match.played;
      catchUp(options.game, match, now, (checksums) => send({ type: 'checksums', from, checksums }));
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

function catchUp<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  match: Match<State, Input>,
  now: number,
  ran: (checksums: number[]) => void,
): void {
  if (match.played === match.steps.length) return;
  const checksums: number[] = [];
  for (; match.played < match.steps.length; match.played += 1) {
    match.previous = match.current;
    match.current = runStep(game, match, match.current, match.steps[match.played], match.played);
    checksums.push(stateChecksum(match.current));
  }
  match.steppedAt = now;
  ran(checksums);
}

// Played again rather than kept, so a page holds no old states and can answer for any step it has run.
function stateAfter<State, Input extends InputValue>(game: RealtimeGame<State, Input>, match: Match<State, Input>, step: number): State {
  if (!Number.isInteger(step) || step < 0 || step >= match.played) {
    throw new Error(`The relay asked for this page's state after step ${step}, but this page has not played it yet: it has played ${match.played} so far.`);
  }
  let state = startState(game, match);
  for (let index = 0; index <= step; index += 1) state = runStep(game, match, state, match.steps[index], index);
  return state;
}
