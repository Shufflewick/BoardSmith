import type { RealtimeGame, WholeRandom } from './index.js';

const SIZE = 8;
const MAX_SEATS = 4;
const STUN_STEPS = 3;
const DIRECTIONS = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } } as const;

type Direction = keyof typeof DIRECTIONS;

export type ShoveInput = { readonly move?: Direction; readonly push?: boolean };

interface Cell {
  readonly x: number;
  readonly y: number;
}

interface Pawn extends Cell {
  readonly stun: number;
  readonly score: number;
}

export interface ShoveState {
  readonly pawns: readonly Pawn[];
  /** Hidden until a step reveals it from that step's relay number; null only before the first step. */
  readonly gem: Cell | null;
}

const sameCell = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;
const onBoard = ({ x, y }: Cell) => x >= 0 && x < SIZE && y >= 0 && y < SIZE;
const offset = (cell: Cell, d: Cell): Cell => ({ x: cell.x + d.x, y: cell.y + d.y });

// Inputs arrive from players' browsers, so anything but a known direction means "stand still".
function heldMove(input: unknown): { direction: Cell; push: boolean } | null {
  if (typeof input !== 'object' || input === null) return null;
  const { move, push } = input as { move?: unknown; push?: unknown };
  if (typeof move !== 'string' || !Object.hasOwn(DIRECTIONS, move)) return null;
  return { direction: DIRECTIONS[move as Direction], push: push === true };
}

function moveSeat(pawns: Pawn[], index: number, input: ShoveInput | undefined): void {
  const held = heldMove(input);
  const pawn = pawns[index];
  if (held === null || pawn.stun > 0) return;
  const target = offset(pawn, held.direction);
  if (!onBoard(target)) return;
  const blocker = pawns.findIndex((other) => sameCell(other, target));
  if (blocker !== -1) {
    const behind = offset(target, held.direction);
    if (!held.push || !onBoard(behind) || pawns.some((other) => sameCell(other, behind))) return;
    // A seat that has already acted this step loses its next STUN_STEPS inputs; one yet to act loses this step's among them.
    pawns[blocker] = { ...pawns[blocker], ...behind, stun: blocker < index ? STUN_STEPS + 1 : STUN_STEPS };
  }
  pawns[index] = { ...pawn, ...target };
}

function revealGem(pawns: readonly Pawn[], revealRandom: WholeRandom): Cell {
  const free = Array.from({ length: SIZE * SIZE }, (_, i) => ({ x: i % SIZE, y: Math.trunc(i / SIZE) }))
    .filter((cell) => !pawns.some((pawn) => sameCell(pawn, cell)));
  return free[revealRandom.int(free.length)];
}

/**
 * A small real-time game for BoardSmith's own tests. Pawns walk an 8x8 board one cell a step;
 * pushing into another pawn shoves it one cell and stuns it for its next 3 inputs. A gem, revealed
 * from the relay's per-step number, scores for whichever pawn ends a step on it, shoved there or not.
 * Seats act in seat order within a step.
 */
export const shove: RealtimeGame<ShoveState, ShoveInput> = {
  setup: ({ seats }) => {
    if (seats > MAX_SEATS) throw new Error(`Shove seats 1 to ${MAX_SEATS} players, got ${seats}.`);
    return { pawns: Array.from({ length: seats }, (_, i) => ({ x: i * 2, y: 0, stun: 0, score: 0 })), gem: null };
  },
  step: (state, { inputs, revealRandom }) => {
    const pawns = [...state.pawns];
    pawns.forEach((_, index) => moveSeat(pawns, index, inputs.get(index + 1)));
    const scored = pawns.map((pawn) => ({
      ...pawn,
      stun: Math.max(0, pawn.stun - 1),
      score: state.gem !== null && sameCell(pawn, state.gem) ? pawn.score + 1 : pawn.score,
    }));
    const kept = state.gem !== null && !scored.some((pawn) => sameCell(pawn, state.gem!));
    return { pawns: scored, gem: kept ? state.gem : revealGem(scored, revealRandom) };
  },
};
