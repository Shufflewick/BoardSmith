import { defineSchema, directions, nextSeat, piece, rulesFor, squareGrid, value, zone, type DeepReadonly, type Draft, type StateOf } from '../index.js';

const checker = piece({ seat: value<number>(), king: value<boolean>(), square: value<string>() });

type Outcome = { kind: 'win'; winner: number } | { kind: 'draw'; reason: 'forty-move-rule' | 'threefold-repetition' };

export const schema = defineSchema({
  pieces: zone(checker),
  turn: value<number>(),
  // The seat to move has moved and has only to end its turn.
  moved: value<boolean>(),
  outcome: value<Outcome | null>(),
  pliesSinceProgress: value<number>(),
  // How often each position has occurred since the last capture or man move.
  positions: value<Record<string, number>>(),
});
type Checkers = StateOf<typeof schema>;
type Board = DeepReadonly<Checkers>;

const DRAW_PLY_LIMIT = 80;
const REPETITION_LIMIT = 3;

export const board = squareGrid(8, 8);
// Play is on the dark squares only.
export const isDark = (at: string): boolean => (board.cell(at).row + board.cell(at).col) % 2 === 1;

interface Step {
  readonly to: string;
  readonly captured: string | null;
}

function occupant(state: Board): Map<string, string> {
  return new Map(Object.entries(state.pieces).map(([id, { square: at }]) => [at, id]));
}

function steps(state: Board, id: string, onlyCaptures: boolean, at = occupant(state)): Step[] {
  const { seat, king, square: from } = state.pieces[id]!;
  const open = (name: string | null): name is string => name !== null && !at.has(name);
  const opponentOn = (name: string | null): name is string => name !== null && at.has(name) && state.pieces[at.get(name)!]!.seat !== seat;
  return directions.diagonal
    .filter(([dRow]) => king || dRow === (seat === 1 ? 1 : -1))
    .flatMap((way) => {
      const over = board.offset(from, way);
      const landing = board.offset(from, way, 2);
      const jump = open(landing) && opponentOn(over) ? [{ to: landing, captured: over }] : [];
      return !onlyCaptures && open(over) ? [...jump, { to: over, captured: null }] : jump;
    });
}

const crowned = (seat: number, at: string): boolean => board.cell(at).row === (seat === 1 ? 7 : 0);

// Every way a piece's jumps can go on from here: a multi-jump must be finished, and ends when the man is crowned.
function jumps(state: Board, id: string, at = occupant(state)): string[][] {
  const jumper = state.pieces[id]!;
  return steps(state, id, true, at).flatMap(({ to, captured }) => {
    if (!jumper.king && crowned(jumper.seat, to)) return [[to]];
    const { [at.get(captured!)!]: _taken, ...rest } = state.pieces;
    const further = jumps({ ...state, pieces: { ...rest, [id]: { ...jumper, square: to } } }, id);
    return further.length === 0 ? [[to]] : further.map((path) => [to, ...path]);
  });
}

// Each piece the seat may move now, with every path it may take: captures are mandatory, and a multi-jump is one move.
function legal(state: Board, seat: number): Map<string, string[][]> {
  const own = Object.keys(state.pieces).filter((id) => state.pieces[id]!.seat === seat);
  const at = occupant(state);
  const captures = new Map(own.map((id) => [id, jumps(state, id, at)] as const).filter(([, found]) => found.length > 0));
  if (captures.size > 0) return captures;
  return new Map(own.map((id) => [id, steps(state, id, false, at).map((step) => [step.to])] as const).filter(([, found]) => found.length > 0));
}

function positionKey(pieces: Board['pieces'], toMove: number): string {
  const placed = Object.values(pieces).map((p) => `${p.square}:${p.seat}${p.king ? 'K' : 'm'}`);
  return `${toMove}|${placed.sort().join(',')}`;
}

// Settle what can only be judged as the turn reaches a seat: having no move loses, and the two draw rules.
function startTurn(draft: Draft<Checkers>, seat: number): void {
  draft.turn = seat;
  if (legal(draft, seat).size === 0) {
    draft.outcome = { kind: 'win', winner: nextSeat(seat, 2) };
    return;
  }
  if (draft.pliesSinceProgress >= DRAW_PLY_LIMIT) {
    draft.outcome = { kind: 'draw', reason: 'forty-move-rule' };
    return;
  }
  const key = positionKey(draft.pieces, seat);
  const occurrences = (draft.positions[key] ?? 0) + 1;
  draft.positions[key] = occurrences;
  if (occurrences >= REPETITION_LIMIT) draft.outcome = { kind: 'draw', reason: 'threefold-repetition' };
}

// A capture or a man's move is progress: no earlier position can recur, so the draw counts start again.
function countProgress(draft: Draft<Checkers>, progress: boolean): void {
  draft.pliesSinceProgress = progress ? 0 : draft.pliesSinceProgress + 1;
  if (progress) draft.positions = {};
}

const rules = rulesFor(schema);
const toMove = (state: Board): number[] => (state.outcome === null ? [state.turn] : []);

const move = rules
  .move({ label: 'Move', who: toMove, when: ({ state }) => (state.moved ? 'You have moved: end your turn' : true) })
  .choose('piece', ({ state, seat }) => [...legal(state, seat).keys()], 'Select a piece to move. Jumping is mandatory when a jump exists, and a multi-jump must be finished.')
  .choose('path', ({ state, seat, picks }) => legal(state, seat).get(picks.piece)!, 'Select where it moves, square by square')
  .apply(({ draft, picks }) => {
    const moving = draft.pieces[picks.piece]!;
    let captured = false;
    const progress = !moving.king;
    for (const to of picks.path) {
      const [over] = board.between(moving.square, to)!;
      if (over !== undefined) {
        delete draft.pieces[occupant(draft).get(over)!];
        captured = true;
      }
      moving.square = to;
    }
    moving.king ||= crowned(moving.seat, moving.square);
    countProgress(draft, captured || progress);
    draft.moved = true;
  });

const endTurn = rules
  .move({ label: 'End Turn', who: toMove, when: ({ state }) => (state.moved ? true : 'Move a piece first') })
  .apply(({ draft, seat }) => {
    draft.moved = false;
    startTurn(draft, nextSeat(seat, 2));
  });

export const checkers = rules.game({
  name: 'Checkers',
  players: { min: 2, max: 2 },
  setup: ({ newId }) => {
    const pieces: Checkers['pieces'] = {};
    for (const at of board.cells) {
      const { row } = board.cell(at);
      if (isDark(at) && (row < 3 || row > 4)) pieces[newId()] = { seat: row < 3 ? 1 : 2, king: false, square: at };
    }
    return { pieces, turn: 1, moved: false, outcome: null, pliesSinceProgress: 0, positions: { [positionKey(pieces, 1)]: 1 } };
  },
  moves: { move, endTurn },
  // The game ends only once an outcome is set.
  result: (state) => {
    const outcome = state.outcome!;
    return outcome.kind === 'win' ? { winners: [outcome.winner] } : { draw: true };
  },
  tutorial: {
    learner: 1,
    lessons: [
      {
        id: 'capture',
        title: 'Capturing',
        // The learner's man at b6 can take c5 and then c3; the spare at g3 leaves seat 2 a move once the turn ends.
        setup: () => {
          const pieces = { learner: { seat: 1, king: false, square: 'b6' }, first: { seat: 2, king: false, square: 'c5' }, second: { seat: 2, king: false, square: 'c3' }, spare: { seat: 2, king: false, square: 'g3' } };
          return { pieces, turn: 1, moved: false, outcome: null, pliesSinceProgress: 0, positions: { [positionKey(pieces, 1)]: 1 } };
        },
        steps: [
          { move: 'move', picks: { piece: 'learner' }, text: 'A capture is available, and in checkers you must take it. Move your piece: jump c5 to d4, then c3 to b2. A multi-jump is one move.' },
          { move: 'endTurn', text: 'The capture chain is complete. End your turn.' },
        ],
      },
    ],
  },
  bot: {
    // Nothing in checkers is hidden, so the view is the whole state.
    fill: (view) => view,
    score: (state, seat) => {
      if (state.outcome !== null) return state.outcome.kind === 'draw' ? 0.5 : state.outcome.winner === seat ? 1 : 0;
      const balance = Object.values(state.pieces).reduce((sum, one) => sum + (one.seat === seat ? 1 : -1) * (one.king ? 1.5 : 1), 0);
      return 0.5 + balance / 36;
    },
  },
});
