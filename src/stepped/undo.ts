import { key, play, settle, skipsUndo, type GameRules, type Played, type Settled, type Submission, type UndoRow } from './moves.js';
import { applyChanges, isEnded, seatRefusal, type State } from './state.js';

export type Undone<T> = ({ readonly ok: true; readonly rows: readonly UndoRow[] } & Settled<T>) | { readonly ok: false; readonly reason: string };

type Reach = { readonly ok: true; readonly index: number } | { readonly ok: false; readonly reason: string };

const refuse = (reason: string): Reach => ({ ok: false, reason });

// A move that throws here was made from another position than its own, so it is refused rather than the rules' mistake.
function replayed<T>(game: GameRules<T>, state: State<T>, submission: Submission): Played<T> | null {
  try {
    return play(game, state, submission);
  } catch {
    return null;
  }
}

// The later moves, replayed from before the seat's move, must come out exactly as they did, and stand or not as they did: then nothing since depends on it.
function standsWithout<T>(game: GameRules<T>, state: State<T>, rows: readonly UndoRow[], index: number): boolean {
  const later = rows.slice(index + 1);
  const undone = applyChanges(state, rows[index]!.inverses);
  let reached = applyChanges(state, [...[...later].reverse().flatMap((row) => row.inverses), ...rows[index]!.inverses]);
  for (const row of later) {
    const result = replayed(game, { ...reached, nextId: row.nextId }, { seat: row.seat, move: row.move, picks: row.picks, step: reached.steps[row.seat]! });
    if (!result?.ok || result.undo.irreversible !== row.irreversible) return false;
    reached = result.state;
  }
  return !isEnded(reached) && key(reached.data) === key(undone.data);
}

function lastTakeBack<T>(game: GameRules<T>, rows: readonly UndoRow[], seat: number): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) if (rows[index]!.seat === seat && !skipsUndo(game, rows[index]!.move)) return index;
  return -1;
}

// The seat's own later moves are ones undo skips, which raise its step as every move does.
function laterStop(later: readonly UndoRow[], seat: number): string | undefined {
  if (later.some((other) => other.seat !== seat && other.raised.includes(seat))) return "Another player's move since then changed what you may do, so your earlier moves cannot be taken back.";
  if (later.some((other) => other.fence !== undefined)) return 'A move since then cannot be taken back, so neither can your earlier ones.';
  return undefined;
}

// A seat takes back its own last move while nothing since depends on it, so its turn and other seats' choices stay as they are.
function reach<T>(game: GameRules<T>, state: State<T>, rows: readonly UndoRow[], seat: number): Reach {
  const index = lastTakeBack(game, rows, seat);
  if (index === -1) return refuse('You have no moves to take back.');
  const row = rows[index]!;
  const later = rows.slice(index + 1);
  const stop = row.irreversible ?? row.fence ?? laterStop(later, seat);
  if (stop !== undefined) return refuse(stop);
  const mover = later.some((other) => other.seat === seat) ? 'A move' : "Another player's move";
  if (!standsWithout(game, state, rows, index)) return refuse(`${mover} since then depends on your last move, so it cannot be taken back.`);
  return { ok: true, index };
}

/** Whether the seat may take back its last move now: true, or the reason it may not. `rows` are every move's undo rows, oldest first. */
export function canUndo<T>(game: GameRules<T>, state: State<T>, rows: readonly UndoRow[], seat: number): true | string {
  const noSeat = seatRefusal(state, seat, 'game');
  if (noSeat !== undefined) return noSeat;
  const found = reach(game, state, rows, seat);
  return found.ok ? true : found.reason;
}

export function undoable<T>(game: GameRules<T>, state: State<T>, rows: readonly UndoRow[]): number[] {
  return [...new Set(rows.map(({ seat }) => seat))].filter((seat) => canUndo(game, state, rows, seat) === true).sort((a, b) => a - b);
}

// No move before a fenced row can be taken back, so rows before the fence before it never matter; one fence further back keeps the reason for a seat whose last move came just before the last fence.
export function kept(rows: readonly UndoRow[]): readonly UndoRow[] {
  const fences = rows.flatMap((row, index) => (row.fence === undefined ? [] : [index]));
  return fences.length < 2 ? rows : rows.slice(fences.at(-2));
}

/**
 * Take back the seat's last move by applying its recorded inverses, leaving every other seat's
 * moves in place. Returns the rows without the one taken back, for the host to keep.
 */
export function undo<T>(game: GameRules<T>, state: State<T>, rows: readonly UndoRow[], request: { readonly seat: number; readonly step: number }): Undone<T> {
  const { seat } = request;
  const noSeat = seatRefusal(state, seat, 'game');
  if (noSeat !== undefined) return { ok: false, reason: noSeat };
  if (request.step !== state.steps[seat]) return { ok: false, reason: 'This undo was asked for against an earlier step of the game. Look at the board again.' };
  const found = reach(game, state, rows, seat);
  if (!found.ok) return found;
  const { inverses } = rows[found.index]!;
  const { state: next, changes } = settle(game, state, applyChanges(state, inverses), inverses, seat);
  return { ok: true, state: next, changes, rows: rows.filter((_, i) => i !== found.index) };
}
