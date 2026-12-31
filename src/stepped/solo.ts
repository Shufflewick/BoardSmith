import type { Answer, SoloMove, SoloRun } from '../ui/host/format.js';
import { searchMove } from './bot.js';
import type { GameEnding } from './ending.js';
import { addressedTo, type Addressed } from './events.js';
import { awaited, choices, key, nextPick, offers, play, start, waitingIn, type GameRules, type PickOffer, type Played, type SeatChoices, type Settled, type Submission, type Timer, type UndoRow } from './moves.js';
import { due, endingOf, expireAll, runWork } from './platform.js';
import type { Views } from './schema.js';
import { isEnded, type Json, type State } from './state.js';
import { canUndo, undo } from './undo.js';
import { view, viewOf } from './views.js';

// The seat the player of a solo run holds; a bot plays every other.
export const SOLO_SEAT = 1;

const BOT_LEVEL = 'medium';

// Bot moves in a row after which the bots wait for a player who has a move too: a bot that always has one would otherwise never let the player's turn come.
const BOT_RUN = 50;
// Bot moves in a row after which a run the player has no move in is taken never to end, well past what bots need to finish a game the player is out of.
const ENDLESS_RUN = 1000;

// The rules may throw anything, and a host refuses a blank reason.
export function thrownWords(error: unknown): string {
  const said = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return said.trim() === '' ? 'the game gave no reason' : said;
}

type Picks = Submission['picks'];
type Made<T, E> = Extract<Played<T, E>, { readonly ok: true }>;

interface SoloShown {
  readonly view: { readonly data: Json; readonly derived: Json; readonly offers?: SeatChoices; readonly canUndo?: boolean };
  readonly log: readonly string[];
  readonly ending: GameEnding | null;
  // The seats the game waits on now.
  readonly awaiting: readonly number[];
}

// One player's game against bots, from its seed and move list; it throws, saying why for the player, when the list no longer plays. The list leaves out the work the game waited on, which a replay runs before the next entry.
export function createSoloRun<T, E>(game: GameRules<T, Views, unknown, unknown, E>, { seed, moves: kept }: SoloRun) {
  const rules = game as GameRules<T>;
  const begun = (() => {
    try {
      return start(game, { seed, seats: game.players.min });
    } catch (error) {
      throw new Error(`This run cannot start: ${thrownWords(error)}`);
    }
  })();
  let state = begun.state;
  // Each move and work result that stands, oldest first, with the log lines it wrote.
  let standing: readonly { readonly row: UndoRow; readonly log: readonly Addressed<string>[] }[] = [];
  const list: SoloMove[] = [];

  const rows = (): UndoRow[] => standing.map(({ row }) => row);
  const workOwed = (): string | null => due(rules, state).work?.name ?? null;

  const take = (reached: Settled<T>, made: typeof standing): void => {
    state = reached.state;
    standing = made;
  };
  const add = (played: Made<T, E>): readonly E[] => {
    take(played, [...standing, { row: played.undo, log: played.log }]);
    return addressedTo(played.events, SOLO_SEAT);
  };

  const makeMove = (submission: Submission): Answer<{ readonly events: readonly E[] }> => {
    const played = play(game, state, submission);
    if (!played.ok) return played;
    list.push({ seat: submission.seat, move: submission.move, picks: played.undo.picks as Readonly<Record<string, Json>> });
    return { ok: true, events: add(played) };
  };

  const takeBack = (request: { readonly seat: number; readonly step: number }): Answer => {
    // A replay runs the work before the next entry, so an undo listed ahead of its result could not be replayed.
    const waiting = waitingIn(rules, state);
    if (waiting !== null && 'work' in waiting) return { ok: false, reason: `Waiting on ${waiting.label}.` };
    const undone = undo(rules, state, rows(), request);
    if (!undone.ok) return undone;
    take(undone, standing.filter(({ row }) => undone.rows.includes(row)));
    list.push({ seat: request.seat, undo: true });
    return { ok: true };
  };

  // Every seat's idle move, listed as made because time ran out: undo is fenced there, which a plain move of the same name is not.
  const runOut = (window: string | number): readonly E[] | null => {
    const ran = expireAll(game, state, window);
    if (!ran.ok) return null;
    list.push(...ran.undo.map(({ seat, move }) => ({ seat, move, picks: {}, timedOut: true as const })));
    // Every line of the expiry is told with its last move, since none of its moves can be taken back.
    take(ran, [...standing, ...ran.undo.map((row, index) => ({ row, log: index === ran.undo.length - 1 ? ran.log : [] }))]);
    return addressedTo(ran.events, SOLO_SEAT);
  };

  // Read from the list, so a run left and resumed counts on from where it was.
  const botRun = (): number => {
    let run = 0;
    for (let entry = list.at(-1); entry !== undefined && entry.seat !== SOLO_SEAT && !('timedOut' in entry); entry = list.at(-1 - run)) run += 1;
    return run;
  };
  // Seats take turns to move, on from the last bot that did, so one that always has a move leaves the others theirs.
  const inTurn = (bots: readonly number[]): readonly number[] => {
    const last = rows().filter(({ seat }) => seat > SOLO_SEAT).at(-1)?.seat ?? 0;
    return [...bots.filter((seat) => seat > last), ...bots.filter((seat) => seat <= last)];
  };

  const doWork = (work: string): readonly E[] => {
    const done = runWork(game, state, work);
    if (!done.ok) throw new Error(done.reason);
    return add(done);
  };

  // The move of the first bot seat that finds one, or null when every bot waits.
  const botMove = (): readonly E[] | null => {
    const seatOffers = offers(game, state);
    const bots = Object.keys(seatOffers).map(Number).filter((seat) => seat !== SOLO_SEAT && awaited(seatOffers[seat]!));
    const inARow = botRun();
    if (awaited(seatOffers[SOLO_SEAT]!) && inARow >= BOT_RUN) return null;
    if (inARow >= ENDLESS_RUN) throw new Error(`The bots made ${ENDLESS_RUN} moves in a row and the game never came back to you.`);
    const reasons: string[] = [];
    for (const seat of inTurn(bots)) {
      // Seeded by the moves that stand, so everyone given a seed meets the same bot and taking a move back never changes its mind.
      const answer = searchMove(rules, { view: viewOf(game.schema, state as State<unknown>, seat), seats: game.players.min, seat, seed: `${seed}:${standing.length}`, level: BOT_LEVEL });
      if (!answer.ok) {
        reasons.push(`seat ${seat}: ${answer.reason}`);
        continue;
      }
      const played = makeMove({ seat, move: answer.move, picks: answer.picks, step: state.steps[seat]! });
      if (!played.ok) throw new Error(`The bot in seat ${seat} chose ${answer.move}, which the rules refused: ${played.reason}`);
      return played.events;
    }
    const playerMayMove = seatOffers[SOLO_SEAT]!.moves.some(({ available }) => available);
    if (!playerMayMove && due(rules, state).timer === null) throw new Error(`You have no move to make, and no bot makes one${reasons.length === 0 ? '' : ` (${reasons.join('; ')})`}.`);
    return null;
  };

  // An expiry makes a move for each of its seats at once, so it answers for every entry it listed.
  const replayExpiry = (index: number): Answer => {
    const { timer } = due(rules, state);
    if (timer !== null) runOut(timer.window);
    const made = list.slice(index);
    return made.length > 0 && key(made) === key(kept.slice(index, index + made.length)) ? { ok: true } : { ok: false, reason: 'No time limit ran out there.' };
  };

  while (list.length < kept.length) {
    const index = list.length;
    const entry = kept[index]!;
    try {
      for (let work = workOwed(); work !== null; work = workOwed()) doWork(work);
      const step = state.steps[entry.seat] ?? 0;
      const done = 'undo' in entry ? takeBack({ seat: entry.seat, step }) : entry.timedOut === true ? replayExpiry(index) : makeMove({ seat: entry.seat, move: entry.move, picks: entry.picks, step });
      if (!done.ok) throw new Error(done.reason);
    } catch (error) {
      throw new Error(`This run cannot be resumed: move ${index + 1} of it no longer plays in ${game.name}. It may have been made in another version of the game. Start a new run. (${thrownWords(error)})`);
    }
  }

  return {
    // The events of the setup the player is shown as a new run starts; one gone on with has shown them.
    opening: kept.length === 0 ? addressedTo(begun.events, SOLO_SEAT) : [],
    // The seed and everything done, to keep and to replay.
    run: (): SoloRun => ({ seed, moves: [...list] }),
    shown(): SoloShown {
      const seen = view(game, state, SOLO_SEAT) as { data: Json; derived: Json };
      const log = addressedTo([...begun.log, ...standing.flatMap((made) => made.log)], SOLO_SEAT);
      if (isEnded(state)) return { view: seen, log, ending: endingOf(rules, state), awaiting: [] };
      const seatOffers = choices(game, state);
      return {
        view: { ...seen, offers: seatOffers[SOLO_SEAT]!, canUndo: workOwed() === null && canUndo(rules, state, rows(), SOLO_SEAT) === true },
        log,
        ending: null,
        awaiting: Object.keys(seatOffers).map(Number).filter((seat) => awaited(seatOffers[seat]!)),
      };
    },
    timer: (): Timer | null => due(rules, state).timer,
    nextPick: (partial: { readonly move: string; readonly picks: Picks }): Answer<{ readonly next: PickOffer | null }> => nextPick(rules, state, { seat: SOLO_SEAT, ...partial }),
    // The player's move, with the events it showed them.
    play(submission: { readonly move: string; readonly picks: Picks; readonly step: number }): Answer<{ readonly events: readonly E[] }> {
      return makeMove({ seat: SOLO_SEAT, ...submission });
    },
    undo: (request: { readonly step: number }): Answer => takeBack({ seat: SOLO_SEAT, ...request }),
    // Makes the idle move of every seat whose time ran out in the window: the events it showed the player, or null when the game has left that window.
    expire: runOut,
    // The next thing the game owes without the player: the result of its work, or one bot move. Gives the events it showed them, or null when it is the player's to go on.
    step(): readonly E[] | null {
      if (isEnded(state)) return null;
      const work = workOwed();
      return work === null ? botMove() : doWork(work);
    },
  };
}
