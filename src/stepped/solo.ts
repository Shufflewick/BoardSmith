import type { Answer, SoloMove, SoloRun } from '../ui/host/format.js';
import { searchMove } from './bot.js';
import type { GameEnding } from './ending.js';
import { addressedTo, type Addressed } from './events.js';
import { awaited, choices, nextPick, offers, play, start, waitingIn, type GameRules, type PickOffer, type Played, type SeatChoices, type Settled, type Submission, type Timer, type UndoRow } from './moves.js';
import { due, endingOf, expireAll, runWork } from './platform.js';
import type { Views } from './schema.js';
import { isEnded, type Json, type State } from './state.js';
import { canUndo, undo } from './undo.js';
import { view, viewOf } from './views.js';

/** The seat the player of a solo run holds; a bot plays every other. */
export const SOLO_SEAT = 1;

const BOT_LEVEL = 'medium';

// Bot moves in a row after which the bots wait for a player who has a move too: a bot that always has one would otherwise never let the player's turn come.
const BOT_RUN = 50;

type Picks = Submission['picks'];
type Made<T, E> = Extract<Played<T, E>, { readonly ok: true }>;

interface SoloShown {
  readonly view: { readonly data: Json; readonly derived: Json; readonly offers?: SeatChoices; readonly canUndo?: boolean };
  readonly log: readonly string[];
  readonly ending: GameEnding | null;
  /** The seats the game waits on now. */
  readonly awaiting: readonly number[];
}

/**
 * One player's game against bots, from its seed, or from where a run kept as its seed and move list was left. It throws,
 * saying why for the player, when the list no longer plays.
 *
 * The list holds each seat's moves and undos and never the work the game waited on: a replay runs that before the next entry.
 */
export function createSoloRun<T, E>(game: GameRules<T, Views, unknown, unknown, E>, { seed, moves: kept }: SoloRun) {
  const rules = game as GameRules<T>;
  const begun = start(game, { seed, seats: game.players.min });
  let state = begun.state;
  // Each move and work result that stands, oldest first, with the log lines it wrote.
  let standing: readonly { readonly row: UndoRow; readonly log: readonly Addressed<string>[] }[] = [];
  const list: SoloMove[] = [];
  let botRun = 0;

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

  const doWork = (work: string): readonly E[] => {
    const done = runWork(game, state, work);
    if (!done.ok) throw new Error(done.reason);
    return add(done);
  };

  // The move of the first bot seat that finds one, or null when every bot waits.
  const botMove = (): readonly E[] | null => {
    const seatOffers = offers(game, state);
    const waitedOn = Object.keys(seatOffers).map(Number).filter((seat) => awaited(seatOffers[seat]!));
    const playerToMove = waitedOn.includes(SOLO_SEAT);
    if (playerToMove && botRun >= BOT_RUN) return null;
    const reasons: string[] = [];
    for (const seat of waitedOn.filter((one) => one !== SOLO_SEAT)) {
      // Seeded by the moves that stand, so everyone given a seed meets the same bot and taking a move back never changes its mind.
      const answer = searchMove(rules, { view: viewOf(game.schema, state as State<unknown>, seat), seats: game.players.min, seat, seed: `${seed}:${standing.length}`, level: BOT_LEVEL });
      if (!answer.ok) {
        reasons.push(`seat ${seat}: ${answer.reason}`);
        continue;
      }
      const played = makeMove({ seat, move: answer.move, picks: answer.picks, step: state.steps[seat]! });
      if (!played.ok) throw new Error(`The bot in seat ${seat} chose ${answer.move}, which the rules refused: ${played.reason}`);
      botRun += 1;
      return played.events;
    }
    if (!playerToMove && due(rules, state).timer === null) throw new Error(`The game waits on its bots, and none of them has a move (${reasons.join('; ')}).`);
    return null;
  };

  for (const [index, entry] of kept.entries()) {
    try {
      for (let work = workOwed(); work !== null; work = workOwed()) doWork(work);
      const step = state.steps[entry.seat] ?? 0;
      const done = 'undo' in entry ? takeBack({ seat: entry.seat, step }) : makeMove({ seat: entry.seat, move: entry.move, picks: entry.picks, step });
      if (!done.ok) throw new Error(done.reason);
    } catch (error) {
      throw new Error(`This run cannot be resumed: move ${index + 1} of it no longer plays in ${game.name}. It may have been made in another version of the game. Start a new run. (${(error as Error).message})`);
    }
  }

  return {
    /** The seed and everything done, to keep and to replay. */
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
    /** The player's move, with the events it showed them. */
    play(submission: { readonly move: string; readonly picks: Picks; readonly step: number }): Answer<{ readonly events: readonly E[] }> {
      const played = makeMove({ seat: SOLO_SEAT, ...submission });
      if (played.ok) botRun = 0;
      return played;
    },
    undo: (request: { readonly step: number }): Answer => takeBack({ seat: SOLO_SEAT, ...request }),
    /** Makes the idle move of every seat whose time ran out in the window: the events it showed the player, or null when the game has left that window. */
    expire(window: string | number): readonly E[] | null {
      const ran = expireAll(game, state, window);
      if (!ran.ok) return null;
      // Every line and event of the expiry is told with its last move, since none of its moves can be taken back.
      list.push(...ran.undo.map(({ seat, move }) => ({ seat, move, picks: {} })));
      take(ran, [...standing, ...ran.undo.map((row, index) => ({ row, log: index === ran.undo.length - 1 ? ran.log : [] }))]);
      botRun = 0;
      return addressedTo(ran.events, SOLO_SEAT);
    },
    /** The next thing the game owes without the player: the result of its work, or one bot move. Gives the events it showed them, or null when it is the player's to go on. */
    step(): readonly E[] | null {
      if (isEnded(state)) return null;
      const work = workOwed();
      return work === null ? botMove() : doWork(work);
    },
  };
}
