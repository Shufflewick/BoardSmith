import { SeededRandom } from '../utils/random.js';
import { nextPick, offers, play, start, type GameRules, type PickOffer } from './moves.js';
import { declarationOf, pieceIn, type Field, type PieceKind } from './schema.js';
import { freezeJson, type State } from './state.js';
import { view } from './views.js';

export interface HiddenCheckOptions {
  readonly seats: number;
  /** How many random games to play. */
  readonly games?: number;
  /** The most moves each game plays; the position after the last is checked too. */
  readonly plies?: number;
  readonly seed?: string;
}

interface Slot {
  readonly kind: PieceKind<unknown>;
  readonly path: readonly string[];
}

interface ValueSlot {
  readonly path: readonly string[];
  // The field it belongs to, with seats and ids as *, so every copy of one field shares the values it has held.
  readonly field: string;
}

interface Unseen {
  readonly pieces: Slot[];
  readonly values: ValueSlot[];
}

// Every piece and value this seat cannot see, by where it sits; a hidden piece's own fields move with it.
function hiddenSlots(field: Field<unknown>, data: unknown, path: readonly string[], pattern: string, seat: number, hidden: boolean, unseen: Unseen): void {
  const declared = declarationOf(field);
  if (declared.kind === 'value') {
    if (hidden || declared.see === 'nobody') unseen.values.push({ path, field: pattern });
    return;
  }
  if (declared.kind === 'piece' || declared.kind === 'schema') {
    for (const [name, inner] of Object.entries(declared.fields)) hiddenSlots(inner, (data as Record<string, unknown>)[name], [...path, name], `${pattern}.${name}`, seat, hidden, unseen);
    return;
  }
  if (declared.kind === 'perSeat') {
    for (const [owner, copy] of Object.entries(data as Record<string, unknown>)) {
      hiddenSlots(declared.of, copy, [...path, owner], `${pattern}.*`, seat, hidden || (declared.see === 'owner' && owner !== String(seat)), unseen);
    }
    return;
  }
  const kind = pieceIn(declared);
  for (const [id, piece] of Object.entries(data as Record<string, Record<string, unknown>>)) {
    const out = hidden || declared.see === 'nobody' || declared.see === 'secret' || (declared.see === 'each' && !(piece['seenBy'] as number[]).includes(seat));
    if (out) unseen.pieces.push({ kind, path: [...path, id] });
    else hiddenSlots(kind, piece, [...path, id], `${pattern}.*`, seat, false, unseen);
  }
}

type Data = Record<string, unknown>;

function at(data: Data, path: readonly string[]): Data {
  return path.reduce<Data>((inner, key) => inner[key] as Data, data);
}

// The hidden pieces' contents dealt out again among the same places, kind by kind.
function swapContents(data: Data, slots: readonly Slot[], random: SeededRandom): Data {
  const copy = structuredClone(data);
  for (const kind of new Set(slots.map((slot) => slot.kind))) {
    const same = slots.filter((slot) => slot.kind === kind);
    const contents = random.shuffle(same.map((slot) => at(data, slot.path)));
    same.forEach((slot, i) => {
      at(copy, slot.path.slice(0, -1))[slot.path.at(-1)!] = structuredClone(contents[i]);
    });
  }
  return copy;
}

// Each hidden value given another value its field has held in this game, or, with none, its items in another order.
function replaceValues(data: Data, slots: readonly ValueSlot[], held: ReadonlyMap<string, ReadonlySet<string>>, random: SeededRandom): Data {
  const copy = structuredClone(data);
  for (const slot of slots) {
    const now = at(data, slot.path) as unknown;
    const others = [...(held.get(slot.field) ?? [])].filter((text) => text !== JSON.stringify(now));
    const next = others.length > 0 ? JSON.parse(random.pick(others)) : Array.isArray(now) ? random.shuffle(now) : now;
    at(copy, slot.path.slice(0, -1))[slot.path.at(-1)!] = next;
  }
  return copy;
}

// Two hidden pieces' ids traded as zone keys and wherever a value holds them, so an id that names a hidden piece shows up as a difference.
function swapIds(field: Field<unknown>, data: unknown, a: string, b: string): unknown {
  const swapped = (text: string) => (text === a ? b : text === b ? a : text);
  const declared = declarationOf(field);
  const record = data as Record<string, unknown>;
  switch (declared.kind) {
    case 'value':
      return JSON.parse(JSON.stringify(data), (_, inner: unknown) => (typeof inner === 'string' ? swapped(inner) : inner)) as unknown;
    case 'piece':
    case 'schema':
      return Object.fromEntries(Object.entries(declared.fields).map(([name, inner]) => [name, swapIds(inner, record[name], a, b)]));
    case 'perSeat':
      return Object.fromEntries(Object.entries(record).map(([seat, copy]) => [seat, swapIds(declared.of, copy, a, b)]));
    case 'zone': {
      const kind = pieceIn(declared);
      return Object.fromEntries(Object.entries(record).map(([id, piece]) => [swapped(id), swapIds(kind, piece, a, b)]));
    }
  }
}

const MAX_CANDIDATES = 30;

function candidates(offer: PickOffer): unknown[] {
  switch (offer.kind) {
    case 'choose':
      return [...offer.options];
    case 'number':
      return Array.from({ length: Math.min(Math.floor(offer.max) - Math.ceil(offer.min) + 1, MAX_CANDIDATES) }, (_, i) => Math.ceil(offer.min) + i);
    case 'text':
      return ['x'.repeat(offer.minLength)];
    case 'chooseMany': {
      const found: unknown[][] = [];
      const grow = (from: number, picked: unknown[]) => {
        if (found.length >= MAX_CANDIDATES) return;
        if (picked.length >= offer.min) found.push(picked);
        if (picked.length === offer.max) return;
        for (let i = from; i < offer.from.length; i += 1) grow(i + 1, [...picked, offer.from[i]]);
      };
      grow(0, []);
      return found;
    }
  }
}

const MAX_LINES = 400;

function attempt(run: () => unknown): string {
  try {
    return JSON.stringify(run());
  } catch (error) {
    return `threw ${(error as Error).message}`;
  }
}

// Everything the seat is offered: its moves with their reasons, and every pick and verdict along each move.
function offered<T>(game: GameRules<T>, state: State<T>, seat: number): string[] {
  const lines: string[] = [];
  let moves: readonly { move: string; label: string; available: boolean }[] = [];
  lines.push(
    `moves: ${attempt(() => {
      moves = offers(game, state)[seat]!.moves;
      return moves;
    })}`,
  );
  const explore = (move: string, label: string, picks: Record<string, unknown>) => {
    if (lines.length >= MAX_LINES) return;
    let result: ReturnType<typeof nextPick> | undefined;
    lines.push(`${label} with ${JSON.stringify(picks)}: ${attempt(() => (result = nextPick(game, state, { seat, move, picks })))}`);
    if (!result?.ok || !result.next) return;
    const { name } = result.next;
    for (const candidate of candidates(result.next)) explore(move, label, { ...picks, [name]: candidate });
  };
  for (const { move, label, available } of moves) if (available) explore(move, label, {});
  return lines;
}

function randomMove<T>(game: GameRules<T>, state: State<T>, random: SeededRandom): { seat: number; move: string; picks: Record<string, unknown> } | null {
  const choices = Object.entries(offers(game, state)).flatMap(([seat, { moves }]) => moves.filter((offer) => offer.available).map((offer) => ({ seat: Number(seat), move: offer.move })));
  for (const { seat, move } of random.shuffle(choices)) {
    for (let tries = 0; tries < 5; tries += 1) {
      const picks: Record<string, unknown> = {};
      for (;;) {
        const result = nextPick(game, state, { seat, move, picks });
        if (!result.ok) break;
        if (!result.next) return { seat, move, picks };
        picks[result.next.name] = random.pick(candidates(result.next));
      }
    }
  }
  return null;
}

/**
 * Play random games and fail when what a seat is offered (its moves, their reasons, each pick's
 * options and verdicts) depends on what that seat cannot see. At each position it deals the
 * seat's hidden pieces out again, and trades hidden ids, keeping the seat's view the same; any
 * difference in what the seat is offered is a leak. Types protect the UI, not the rules: this is
 * the check for rules code.
 */
export function checkHiddenInformation<T>(game: GameRules<T>, options: HiddenCheckOptions): { readonly positions: number; readonly comparisons: number } {
  const { seats, games = 10, plies = 100, seed = 'hidden-check' } = options;
  let positions = 0;
  let comparisons = 0;
  for (let g = 0; g < games; g += 1) {
    const gameSeed = `${seed}:${g}`;
    const random = new SeededRandom(`${gameSeed}:moves`);
    const held = new Map<string, Set<string>>();
    let state = start(game, { seed: gameSeed, seats });
    for (let ply = 0; ; ply += 1) {
      positions += 1;
      for (let seat = 1; seat <= seats; seat += 1) comparisons += checkSeat(game, state, seat, { held, random, where: `In random game ${g} (seed "${gameSeed}") after ${ply} moves` });
      if (ply === plies) break;
      const next = randomMove(game, state, random);
      if (!next) break;
      const result = play(game, state, { ...next, step: state.steps[next.seat]! });
      if (!result.ok) throw new Error(`The check made a move the game offered and the game refused it: ${result.reason}`);
      state = result.state;
    }
  }
  return { positions, comparisons };
}

interface Run {
  // Every value each hidden field has held so far in this game, as JSON.
  readonly held: Map<string, Set<string>>;
  readonly random: SeededRandom;
  readonly where: string;
}

// Compare what the seat is offered now with what it is offered once its hidden pieces and values change; returns how many comparisons it made.
function checkSeat<T>(game: GameRules<T>, state: State<T>, seat: number, run: Run): number {
  const unseen: Unseen = { pieces: [], values: [] };
  hiddenSlots(game.schema, state.data, [], '', seat, false, unseen);
  const data = state.data as unknown as Data;
  for (const slot of unseen.values) {
    const known = run.held.get(slot.field) ?? new Set<string>();
    run.held.set(slot.field, known.add(JSON.stringify(at(data, slot.path))));
  }
  const variants = [{ what: 'its hidden values were given other values', data: replaceValues(data, unseen.values, run.held, run.random) }];
  if (unseen.pieces.length >= 2) {
    const [a, b] = run.random.shuffle(unseen.pieces).map((slot) => slot.path.at(-1)!);
    variants.push({ what: 'the contents of its hidden pieces were dealt out again', data: swapContents(data, unseen.pieces, run.random) });
    variants.push({ what: `hidden pieces ${a} and ${b} traded ids`, data: swapIds(game.schema, data, a!, b!) as Data });
  }
  const seen = JSON.stringify(view(game, state, seat));
  const real = offered(game, state, seat);
  let comparisons = 0;
  for (const variant of variants) {
    const other = freezeJson({ ...state, data: variant.data }, 'state') as unknown as State<T>;
    if (JSON.stringify(other.data) === JSON.stringify(data) || JSON.stringify(view(game, other, seat)) !== seen) continue;
    comparisons += 1;
    const changed = offered(game, other, seat);
    const index = real.findIndex((line, i) => line !== changed[i]);
    if (index === -1 && real.length === changed.length) continue;
    const first = index === -1 ? real.length : index;
    throw new Error(
      `Seat ${seat} is offered something that depends on what it cannot see. ${run.where}, ${variant.what}; seat ${seat}'s view stayed the same, but what it is offered changed.\n` +
        `  Offered: ${real[first] ?? '(nothing more)'}\n` +
        `  Offered once what it cannot see changed: ${changed[first] ?? '(nothing more)'}\n` +
        "Compute who may move, the reasons a move is unavailable, and each pick's options only from what that seat can see. A move that draws a card and then decides what to do with it is two moves.",
    );
  }
  return comparisons;
}
