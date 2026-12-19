import { addressedTo, due, type Addressed, nextPick, offers, play, start, view, type GameRules, type Json, type PickOffer, type State } from '../../next/index.js';
import type { Answer, TableView } from '../../next/ui/index.js';
import type { RecordedMove, Recording } from '../../next/testing.js';

/** What one seat's page is shown: as the Pub's play page posts it to the frame. */
export interface SeatFrame {
  readonly view: TableView;
  readonly log: readonly string[];
  readonly isComplete: boolean;
  readonly winners: readonly number[];
}

/** Every seat's frame and the move list, for the dev host's pages. */
export interface DevTableShown {
  readonly seats: number;
  readonly moves: readonly RecordedMove[];
  /** How many of the moves the table stands after: fewer than all while it has travelled back. */
  readonly at: number;
  readonly frames: Readonly<Record<number, SeatFrame>>;
}

interface Position {
  readonly state: State<unknown>;
  readonly log: readonly Addressed<string>[];
}

/**
 * The table `boardsmith dev` runs for a boardsmith/next game: it keeps the move list, so it can travel back to any
 * move, and a table on changed rules resumes the list another table played.
 */
export function createDevTable(game: GameRules<unknown>, options: { readonly seats: number; readonly seed: string }) {
  let moves: RecordedMove[] = [];
  let positions: Position[] = [];
  let at = 0;

  const begin = (): Position => {
    const started = start(game, { seed: options.seed, seats: options.seats });
    return { state: started.state, log: started.log };
  };

  // Plays the moves again; the first one the rules refuse or throw at, and every move after it, is dropped.
  const replay = (list: readonly RecordedMove[]): { readonly dropped?: { readonly index: number; readonly reason: string } } => {
    const replayed: Position[] = [begin()];
    const kept: RecordedMove[] = [];
    let dropped: { readonly index: number; readonly reason: string } | undefined;
    for (const [index, move] of list.entries()) {
      const before = replayed.at(-1)!;
      try {
        const played = play(game, before.state, { ...move, step: before.state.steps[move.seat] ?? 0 });
        if (!played.ok) {
          dropped = { index, reason: played.reason };
          break;
        }
        replayed.push({ state: played.state, log: [...before.log, ...played.log] });
        kept.push(move);
      } catch (error) {
        dropped = { index, reason: `the rules threw: ${error instanceof Error ? error.message : String(error)}` };
        break;
      }
    }
    positions = replayed;
    moves = kept;
    at = moves.length;
    return dropped === undefined ? {} : { dropped };
  };
  replay([]);

  const frame = (seat: number, { state, log }: Position): SeatFrame => {
    const seatOffers = offers(game, state);
    const isComplete = due(game, state).work === null && Object.values(seatOffers).every(({ moves: offered }) => offered.length === 0);
    return {
      view: { ...(view(game, state, seat) as { data: Json; derived: Json }), offers: seatOffers[seat]! },
      log: addressedTo(log, seat),
      isComplete,
      winners: [],
    };
  };

  return {
    shown(): DevTableShown {
      const position = positions[at]!;
      const frames = Object.fromEntries(Array.from({ length: options.seats }, (_, i) => [i + 1, frame(i + 1, position)]));
      return { seats: options.seats, moves, at, frames };
    },
    nextPick(seat: number, partial: { readonly move: string; readonly picks: Readonly<Record<string, Json>> }): Answer<{ readonly next: PickOffer | null }> {
      return nextPick(game, positions[at]!.state, { seat, ...partial });
    },
    // A move made while the table stands back in time replaces the moves after it.
    play(seat: number, submission: { readonly move: string; readonly picks: Readonly<Record<string, Json>>; readonly step: number }): Answer {
      const before = positions[at]!;
      const played = play(game, before.state, { seat, ...submission });
      if (!played.ok) return played;
      moves = [...moves.slice(0, at), { seat, move: submission.move, picks: submission.picks }];
      positions = [...positions.slice(0, at + 1), { state: played.state, log: [...before.log, ...played.log] }];
      at = moves.length;
      return { ok: true };
    },
    travel(to: number): void {
      if (!Number.isInteger(to) || to < 0 || to > moves.length) throw new Error(`There is no move ${to} to go back to: the table has ${moves.length} moves.`);
      at = to;
    },
    restart(): void {
      replay([]);
    },
    /** Play the moves another table stood after; returns why a move no longer plays, if one does not. */
    resume(list: readonly RecordedMove[]): string | undefined {
      const { dropped } = replay(list);
      return dropped === undefined ? undefined : `Move ${dropped.index + 1} no longer plays under the changed rules, so the table stands after move ${dropped.index}: ${dropped.reason}`;
    },
    recording(): Recording {
      return { seats: options.seats, seed: options.seed, options: {}, moves: moves.slice(0, at), data: positions[at]!.state.data as Json };
    },
  };
}

export type DevTable = ReturnType<typeof createDevTable>;
