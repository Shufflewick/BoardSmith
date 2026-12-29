import { key, made, offers, offersTo, play, waitingIn, type Advanced, type GameRules, type Played, type Settled, type Timer, type UndoRow, type WorkOptions } from './moves.js';
import type { Told } from './events.js';
import { carriedOut, CarryRefused, type Carried, type Carry } from './carry.js';
import type { GameEnding } from './ending.js';
import { pure } from './pure.js';
import type { Views } from './schema.js';
import { isEnded, seatRefusal, type Json, type State, type TableState } from './state.js';

/** What the platform owes a game now: a clock to run, and work to do. */
export interface Due {
  readonly timer: Timer | null;
  readonly work: { readonly name: string; readonly input: Json } | null;
}

type AnyWork = WorkOptions<unknown, Json, Json, Json, unknown>;

function timerOf<T>(game: GameRules<T>, state: State<T>): Timer | null {
  const timer = isEnded(state) ? null : (game.timer?.(state.data) ?? null);
  if (timer === null || waitingIn(game, state) !== null) return null;
  if (!Number.isFinite(timer.seconds) || timer.seconds <= 0) throw new Error(`${game.name}'s timer gives ${timer.seconds} seconds. Give a time limit of more than 0 seconds, or return null for none.`);
  checkIdle(game, timer.idle);
  return timer;
}

function checkIdle<T>(game: GameRules<T>, idle: string): void {
  const move = Object.hasOwn(game.moves, idle) ? (game.moves[idle] as unknown as { readonly stages: readonly unknown[] }) : undefined;
  if (move === undefined) throw new Error(`${game.name}'s timer names the idle move ${idle}, which is not one of its moves.`);
  if (move.stages.length > 0) throw new Error(`${game.name}'s timer names the idle move ${idle}, which takes picks. The platform has nothing to pick with: name a move that takes none.`);
}

/** The time limit the game is under now, and the work it waits on, for the host to run. */
export function due<T>(game: GameRules<T>, state: State<T>): Due {
  return pure('The timer and the work the game waits on', () => {
    const waiting = waitingIn(game, state);
    return { timer: timerOf(game, state), work: waiting !== null && 'work' in waiting ? { name: waiting.work, input: waiting.input } : null };
  });
}

function workNamed<T>(game: GameRules<T>, name: string): AnyWork | undefined {
  return Object.hasOwn(game.work ?? {}, name) ? (game.work![name] as unknown as AnyWork) : undefined;
}

/** One bounded unit of the named work, from its input and the progress so far. */
export function advance<T>(game: GameRules<T>, request: { readonly work: string; readonly input: Json; readonly progress?: Json }): Advanced<Json, Json> {
  const work = workNamed(game, request.work);
  if (work === undefined) throw new Error(`${game.name} has no work named "${request.work}".`);
  const unit: object = pure(`The work "${request.work}"`, () => work.advance(request.input, request.progress)) ?? {};
  if (('progress' in unit) === ('result' in unit)) throw new Error(`The work "${request.work}" returned ${'progress' in unit ? 'both progress and a result' : 'neither progress nor a result'}. Return { progress } to go on, or { result } once it is done.`);
  return 'result' in unit ? { result: unit.result as Json } : { progress: (unit as { progress: Json }).progress };
}

/** Apply the result of the work the game waits on, as a move only the platform makes: no move before it can be taken back. */
export function finish<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, report: { readonly work: string; readonly input: Json; readonly result: Json }): Played<T, E> {
  const work = workNamed(game, report.work);
  if (work === undefined) return { ok: false, reason: `This game has no work named "${report.work}".` };
  return pure(`The work "${report.work}"`, () => {
    const waiting = waitingIn(game, state);
    if (waiting === null || !('work' in waiting) || waiting.work !== report.work) return { ok: false, reason: `The game is not waiting on ${work.label}.` };
    if (key(waiting.input) !== key(report.input)) return { ok: false, reason: `This result was worked out from other input than the one ${work.label} waits on.` };
    let done;
    try {
      done = made(game, state, { seat: 0, move: report.work, picks: {} }, (draft, tools) => work.apply({ ...tools, draft, result: report.result }));
    } catch (error) {
      if (error instanceof CarryRefused) return { ok: false, reason: error.message };
      throw error;
    }
    return { ...done, undo: { ...done.undo, fence: `The game went on with the result of ${work.label}, so no move before it can be taken back.` } };
  });
}

const LEFT = 'This time limit is for a window the game has left.';

/** Make the idle move for a seat whose time ran out in the window named. The seat cannot take it, or its moves before it, back. */
export function expire<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, request: { readonly seat: number; readonly window: string | number }): Played<T, E> {
  const { seat } = request;
  const noSeat = seatRefusal(state, seat, 'game');
  if (noSeat !== undefined) return { ok: false, reason: noSeat };
  const timer = pure('The timer', () => timerOf(game, state));
  if (timer === null || timer.window !== request.window) return { ok: false, reason: LEFT };
  const idle = offers(game, state)[seat]?.moves.find((offer) => offer.move === timer.idle && offer.available);
  if (idle === undefined) return { ok: false, reason: `Seat ${seat} has no ${(game.moves[timer.idle] as unknown as { options: { label: string } }).options.label} to make now, so its time running out changes nothing.` };
  const played = play(game, state, { seat, move: timer.idle, picks: {}, step: state.steps[seat]! });
  return played.ok ? { ...played, undo: { ...played.undo, fence: 'Your time ran out, so your moves before it cannot be taken back.' } } : played;
}

export type Expired<T, E = unknown> =
  | ({ readonly ok: true; readonly undo: readonly UndoRow[]; readonly seats: readonly number[]; readonly refused: readonly { readonly seat: number; readonly reason: string }[] } & Settled<T> & Told<E>)
  | { readonly ok: false; readonly reason: string };

// One change for every idle seat, so a host makes one call when a window's time runs out, however many seats it holds.
export function expireAll<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, window: string | number): Expired<T, E> {
  const running = (now: State<T>) => pure('The timer', () => timerOf(game, now));
  const timer = running(state);
  if (timer === null || timer.window !== window) return { ok: false, reason: LEFT };
  const moved: { readonly seat: number; readonly played: Extract<Played<T, E>, { readonly ok: true }> }[] = [];
  const refused: { readonly seat: number; readonly reason: string }[] = [];
  let reached = state;
  for (const seat of Object.keys(state.steps).map(Number)) {
    const now = running(reached);
    if (now?.window !== window || now.idle !== timer.idle) break;
    if (!offersTo(game, reached, seat).moves.some((offer) => offer.move === timer.idle && offer.available)) continue;
    const played = expire(game, reached, { seat, window });
    if (!played.ok) {
      refused.push({ seat, reason: played.reason });
      continue;
    }
    moved.push({ seat, played });
    reached = played.state;
  }
  const all = <X>(of: (played: Extract<Played<T, E>, { readonly ok: true }>) => readonly X[]): X[] => moved.flatMap(({ played }) => of(played));
  return { ok: true, state: reached, changes: all((one) => one.changes), events: all((one) => one.events), log: all((one) => one.log), undo: moved.map(({ played }) => played.undo), seats: moved.map(({ seat }) => seat), refused };
}

// How a table game ended, as its rules said when they ended it.
export function endingOf<T>(game: Pick<GameRules<T>, 'name'>, state: TableState<T>): GameEnding {
  if (state.ending === undefined) throw new Error(`${game.name} has not ended, so it has no result yet.`);
  return state.ending;
}

/** What an ended game leaves the next sitting of its campaign, checked as the host will store it. */
export function carryOf<T>(game: GameRules<T>, state: State<T>): Carried {
  if (game.carry === undefined) throw new Error(`${game.name} carries nothing from one sitting to the next. Give its rules.game a carry to make it a campaign.`);
  if (!isEnded(state)) throw new Error(`${game.name} has not ended, so it carries nothing yet.`);
  const carry = game.carry as Carry<unknown, unknown, unknown>;
  const out: unknown = pure('The carry', () => carry.of(state.data));
  return carriedOut(game.name, carry, out, Object.keys(state.steps).length);
}

// The platform stops work that has not finished after this many units.
const WORK_UNITS = 1000;

// Runs the work the game waits on to its result, unit by unit as the platform does, and applies it.
export function runWork<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, state: State<T>, name: string): Played<T, E> {
  const waiting = due(rules as GameRules<T>, state).work;
  // finish refuses work the game is not waiting on, in its own words.
  if (waiting?.name !== name) return finish(rules, state, { work: name, input: null, result: null });
  let progress: Json | undefined;
  for (let unit = 0; unit < WORK_UNITS; unit += 1) {
    const advanced = advance(rules as GameRules<T>, { work: name, input: waiting.input, ...(progress === undefined ? {} : { progress }) });
    if ('result' in advanced) return finish(rules, state, { work: name, input: waiting.input, result: advanced.result });
    progress = advanced.progress;
  }
  throw new Error(`The work "${name}" had not finished after ${WORK_UNITS} units, where the platform stops it. Do more in each unit, or less work in all.`);
}
