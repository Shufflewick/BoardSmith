import { settle, type GameRules, type Settled, type UndoRow } from './moves.js';
import { applyChanges, type State } from './state.js';

export type Undone<T> = ({ readonly ok: true; readonly rows: readonly UndoRow[] } & Settled<T>) | { readonly ok: false; readonly reason: string };

type Reach = { readonly ok: true; readonly index: number } | { readonly ok: false; readonly reason: string };

const overlaps = (a: readonly string[], b: readonly string[]): boolean => a.slice(0, b.length).every((key, i) => key === b[i]);

function touch(row: UndoRow, other: UndoRow): boolean {
  return row.inverses.some(({ path }) => other.inverses.some((theirs) => overlaps(path, theirs.path) || overlaps(theirs.path, path)));
}

// A seat takes back its own last move while nothing since depends on it, so its turn and other seats' choices stay as they are.
function reach(rows: readonly UndoRow[], seat: number): Reach {
  let index = rows.length - 1;
  while (index >= 0 && rows[index]!.seat !== seat) index -= 1;
  if (index === -1) return { ok: false, reason: 'You have no moves to take back.' };
  const row = rows[index]!;
  const stop = row.irreversible ?? row.fence;
  if (stop !== undefined) return { ok: false, reason: stop };
  for (const later of rows.slice(index + 1)) {
    if (later.raised.includes(seat)) return { ok: false, reason: "Another player's move since then changed what you may do, so your earlier moves cannot be taken back." };
    if (later.fence !== undefined) return { ok: false, reason: 'A move since then cannot be taken back, so neither can your earlier ones.' };
    if (touch(row, later)) return { ok: false, reason: "Another player's move since then changed the same part of the game, so your last move cannot be taken back." };
  }
  return { ok: true, index };
}

/** Whether the seat may take back its last move now: true, or the reason it may not. `rows` are every move's undo rows, oldest first. */
export function canUndo(rows: readonly UndoRow[], seat: number): true | string {
  const found = reach(rows, seat);
  return found.ok ? true : found.reason;
}

/**
 * Take back the seat's last move by applying its recorded inverses, leaving every other seat's
 * moves in place. Returns the rows without the one taken back, for the host to keep.
 */
export function undo<T>(game: GameRules<T>, state: State<T>, rows: readonly UndoRow[], request: { readonly seat: number; readonly step: number }): Undone<T> {
  const { seat } = request;
  if (!Object.hasOwn(state.steps, seat)) return { ok: false, reason: `There is no seat ${seat} in this game.` };
  if (request.step !== state.steps[seat]) return { ok: false, reason: 'This undo was asked for against an earlier step of the game. Look at the board again.' };
  const found = reach(rows, seat);
  if (!found.ok) return found;
  const { inverses } = rows[found.index]!;
  const { state: next, changes, offers } = settle(game, state, applyChanges(state, inverses), inverses, seat);
  return { ok: true, state: next, changes, offers, rows: rows.filter((_, i) => i !== found.index) };
}
