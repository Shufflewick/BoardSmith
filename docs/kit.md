# The standard kit

`@boardsmith/engine/stepped` ships a few small helpers for what most games need: playing cards, hands, moving pieces between zones, turn order, and square and hex grids. They are plain functions and plain schema fields; nothing else in the engine depends on them, and a game that needs something different writes its own.

This page assumes you know [how rules are written](./rules.md).

| Helper | What it is |
|---|---|
| `Suit`, `cardFields`, `standardCard`, `StandardCard` | a playing card's fields, piece kind and type |
| `cardName(card)`, `suitNames` | a card in words, "Queen of hearts", and each suit's name |
| `standardDeck(newId)` | a full 52-card deck, keyed by new ids |
| `handOf(hands, seat)` | one seat's entry from a per-seat field |
| `movePiece(from, to, id)` | move a piece from one zone to another under the same id |
| `nextSeat(seat, seats)` | the seat after this one, wrapping to 1 |
| `squareGrid`, `hexGrid`, `directions` | a board of named cells, and the steps across it |
| `Board`, `Cell`, `Offset` | the grid types |

## Cards

```ts
type Suit = 'H' | 'D' | 'C' | 'S';
const cardFields = { rank: value<number>(), suit: value<Suit>() };   // rank 1 (ace) to 13 (king)
const suitNames = { H: 'hearts', D: 'diamonds', C: 'clubs', S: 'spades' };
const standardCard = piece(cardFields, { name: cardName });
type StandardCard = StateOf<typeof standardCard>;                    // { rank: number; suit: Suit }

function cardName(card: StandardCard): string;                        // "Queen of hearts"
function standardDeck(newId: () => string): Record<string, StandardCard>;
```

- `standardCard` is a piece kind: use it in a zone, `zone(standardCard)`.
- `standardDeck(newId)` returns 52 cards, ace to king of hearts, then diamonds, clubs and spades, each under an id from `newId`. Call it in `setup` and put the result in a zone. It is in order: shuffle when you deal.
- The ace is rank 1. A game where aces are high compares ranks with its own function.
- To give a card more fields, spread `cardFields` into a new piece kind and keep its name: `piece({ ...cardFields, faceUp: value<boolean>() }, { name: cardName })`. A card of that kind is not a `standardCard`, so `standardDeck` does not make it; build the deck from `standardDeck`'s cards, adding the field.

## Hands and moving pieces

```ts
function handOf<H>(hands: Readonly<Record<number, H>>, seat: number): H;
function movePiece<P>(from: Record<string, P>, to: Record<string, P>, id: string): P;
```

- `handOf` reads one seat's entry of a per-seat field, such as `hands: perSeat(zone(standardCard), { see: 'owner' })`. It works on the state (in `who`, `when` and picks) and on a draft (in `apply` and `after`). A seat with no entry throws, naming the seats there are, rather than returning `undefined`.
- `movePiece` takes the piece out of `from` and puts it in `to` under the same id, and returns it. Use it on a draft. Both zones must hold the same kind of piece; a piece moving to a zone of another kind is written by hand (delete it from one, build the new piece in the other). A missing id throws.

Because the id stays the same, a card moved from a hidden hand to a table everyone sees is the same card to the rules, and the engine knows it was shown (see [Hidden information](./rules.md#hidden-information)).

## Turn order

```ts
function nextSeat(seat: number, seats: number): number;
```

The seat after `seat` at a table of `seats`, from the last seat back to 1. A seat outside 1 to `seats` throws. Every rule is handed `seats`: `who` as its second argument, `when`, picks and `apply` in their context, `setup` and `after` in their tools.

## A card game with the kit

Each seat plays one card to a trick; the highest card of the suit led takes the trick, unless a trump was played. Once every card dealt is played, the seats with the most tricks win.

<!-- typecheck: game src/rules/index.ts -->
```ts
import {
  defineSchema,
  handOf,
  movePiece,
  nextSeat,
  perSeat,
  rulesFor,
  standardCard,
  standardDeck,
  value,
  zone,
  type DeepReadonly,
  type StandardCard,
  type StateOf,
  type Suit,
} from '@boardsmith/engine/stepped';

const SUITS: readonly Suit[] = ['H', 'D', 'C', 'S'];
const HAND = 5;

const schema = defineSchema({
  deck: zone(standardCard, { see: 'nobody' }),
  hands: perSeat(zone(standardCard), { see: 'owner' }),
  trick: zone(standardCard),
  // Who played each card of the trick, by card id, in the order played.
  playedBy: value<{ card: string; seat: number }[]>(),
  taken: zone(standardCard),
  trumps: value<Suit>(),
  turn: value<number>(),
  tricks: perSeat(value<number>()),
});
type Tricks = DeepReadonly<StateOf<typeof schema>>;

// Aces high: rank 1 counts above the king.
const high = (card: StandardCard): number => (card.rank === 1 ? 14 : card.rank);

function playable(state: Tricks, seat: number): string[] {
  const hand = handOf(state.hands, seat);
  const led = state.playedBy[0];
  const suit = led === undefined ? null : state.trick[led.card]!.suit;
  const following = Object.keys(hand).filter((id) => hand[id]!.suit === suit);
  return following.length > 0 ? following : Object.keys(hand);
}

const rules = rulesFor(schema);

const play = rules
  .move({ label: 'Play a card', who: (state) => state.turn })
  .choose('card', ({ state, seat }) => playable(state, seat), 'Choose a card; follow the suit led if you can')
  .apply(({ draft, seat, seats, picks, log }) => {
    const card = movePiece(handOf(draft.hands, seat), draft.trick, picks.card);
    draft.playedBy = [...draft.playedBy, { card: picks.card, seat }];
    log(`Seat ${seat} played ${card.rank}${card.suit}.`);
    draft.turn = nextSeat(seat, seats);
  });

export const game = rules.game({
  name: 'Tricks',
  players: { min: 2, max: 4 },
  setup: ({ newId, random, perSeat: eachSeat }) => ({
    deck: standardDeck(newId),
    hands: eachSeat(() => ({})),
    trick: {},
    playedBy: [],
    taken: {},
    trumps: random.pick(SUITS),
    turn: 1,
    tricks: eachSeat(() => 0),
  }),
  after: (draft, { random, seats, log, end }) => {
    if (Object.keys(draft.deck).length === 52) {
      const order = random.shuffle(Object.keys(draft.deck));
      order.slice(0, HAND * seats).forEach((id, i) => movePiece(draft.deck, handOf(draft.hands, (i % seats) + 1), id));
    }
    if (draft.playedBy.length < seats) return;
    const led = draft.trick[draft.playedBy[0]!.card]!.suit;
    const strength = ({ card }: { card: string }): number => {
      const { suit } = draft.trick[card]!;
      return (suit === draft.trumps ? 100 : suit === led ? 0 : -100) + high(draft.trick[card]!);
    };
    const winner = draft.playedBy.reduce((best, next) => (strength(next) > strength(best) ? next : best)).seat;
    for (const { card } of draft.playedBy) movePiece(draft.trick, draft.taken, card);
    draft.playedBy = [];
    draft.tricks[winner]! += 1;
    draft.turn = winner;
    log(`Seat ${winner} takes the trick.`);
    if (Object.keys(handOf(draft.hands, winner)).length > 0) return;
    const most = Math.max(...Object.values(draft.tricks));
    end({ winners: Object.keys(draft.tricks).map(Number).filter((seat) => draft.tricks[seat] === most), scores: draft.tricks });
  },
  moves: { play },
});
```

What each helper does here:

- `standardDeck(newId)` fills the deck in `setup`. `after` runs right after `setup`, sees a full deck, shuffles the ids with `random.shuffle` and deals with `movePiece` into each seat's hand.
- `handOf(state.hands, seat)` reads a hand in the pick and in `after`, on the state and on a draft alike.
- `movePiece` moves a card from a hand to the trick, then from the trick to `taken`. Each is a `standardCard` zone, so the card keeps its id and its type throughout.
- `nextSeat(seat, seats)` passes the turn, with the seat count `apply` is handed.
- `playedBy` keeps the order of play as a list of `{ card, seat }`, replaced whole on each change (drafts never `push`). The cards themselves stay keyed by id in zones.

Each seat sees its own hand and only the count of the others'; everyone sees the trick and the cards taken. Since playing a card shows it, no move here can be taken back.

## Grids

```ts
type Offset = readonly [rows: number, cols: number];
interface Cell { readonly row: number; readonly col: number }

interface Board {
  readonly cells: readonly string[];
  cell(name: string): Cell;
  offset(name: string, by: Offset, times?: number): string | null;
  neighbors(name: string, ways?: readonly Offset[]): string[];
  ray(name: string, direction: Offset): string[];
  between(from: string, to: string): string[] | null;
}

function squareGrid(cols: number, rows: number): Board;
function hexGrid(cols: number, rows: number): Board;

const directions: {
  orthogonal: [[-1, 0], [0, -1], [0, 1], [1, 0]];
  diagonal: [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  hex: [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0]];
};
```

A board is a fixed shape, not state. Make it once at the top of the rules file and keep the pieces' positions in the schema as cell names: `square: value<string>()`.

**Cell names** are as on a chess board: a column letter, then the row counted from the bottom. `a1` is the bottom-left cell. A grid has 1 to 26 columns.

**`Cell`** is where a cell sits, counted from the **top-left**, both from 0: on an 8 by 8 grid, `a1` is `{ row: 7, col: 0 }` and `h8` is `{ row: 0, col: 7 }`. An `Offset` is a step in those terms: `[rows down, columns right]`, so `[-1, 0]` is one row up.

| Method | Returns |
|---|---|
| `cells` | every cell's name, row by row from the top, each row left to right |
| `cell(name)` | its `Cell`; an unknown name throws |
| `offset(name, by, times = 1)` | the cell `times` steps of `by` away, or `null` off the board |
| `neighbors(name, ways?)` | the cells one step away in each of `ways` that are on the board; by default the grid's sides |
| `ray(name, direction)` | every cell from here to the edge in one direction, nearest first, not including `name` |
| `between(from, to)` | the cells strictly between two cells on one straight line, or `null` when no line joins them |

- **`squareGrid(cols, rows)`**: neighbours share a side (`directions.orthogonal`). Lines for `between` run along rows, columns and diagonals.
- **`hexGrid(cols, rows)`**: a rhombus of hexes, as a Hex board is laid out, each row half a hex right of the one above. Neighbours and lines run along the six sides (`directions.hex`).

Steps must be whole numbers, and a ray of `[0, 0]` throws. Pass your own offsets to `neighbors` for other shapes, such as a knight's moves.

### A square grid

Rooks start on the bottom and top rows of a 5 by 5 board. A rook slides any distance along a row or column until blocked, or jumps over a piece right beside it to the empty cell beyond. The first rook to reach the far row wins; a seat with no move loses.

<!-- typecheck: game src/rules/rooks.ts -->
```ts
import { defineSchema, directions, nextSeat, piece, rulesFor, squareGrid, value, zone, type Board, type DeepReadonly, type Offset, type StateOf } from '@boardsmith/engine/stepped';

export const board: Board = squareGrid(5, 5);
const LAST_ROW = 4;

const rook = piece({ seat: value<number>(), square: value<string>() });
const schema = defineSchema({
  rooks: zone(rook),
  turn: value<number>(),
});
type Rooks = DeepReadonly<StateOf<typeof schema>>;

const occupied = (state: Rooks, at: string): boolean => Object.values(state.rooks).some((one) => one.square === at);

// Slide along a row or column up to the first taken cell.
function slides(state: Rooks, from: string): string[] {
  return directions.orthogonal.flatMap((way) => {
    const path = board.ray(from, way);
    const blocked = path.findIndex((at) => occupied(state, at));
    return blocked === -1 ? path : path.slice(0, blocked);
  });
}

// Jump a piece beside you to the empty cell beyond it.
function jumps(state: Rooks, from: string): string[] {
  return directions.orthogonal
    .map((way) => board.offset(from, way, 2))
    .filter((to): to is string => to !== null && !occupied(state, to) && board.between(from, to)!.every((at) => occupied(state, at)));
}

const destinations = (state: Rooks, id: string): string[] => [...slides(state, state.rooks[id]!.square), ...jumps(state, state.rooks[id]!.square)];
const movable = (state: Rooks, seat: number): string[] => Object.keys(state.rooks).filter((id) => state.rooks[id]!.seat === seat && destinations(state, id).length > 0);
const goal = (seat: number): number => (seat === 1 ? 0 : LAST_ROW);

const rules = rulesFor(schema);

const move = rules
  .move({ label: 'Move a rook', who: (state) => state.turn })
  .choose('rook', ({ state, seat }) => movable(state, seat), 'Choose a rook')
  .choose('to', ({ state, picks }) => destinations(state, picks.rook), 'Choose where it goes')
  .apply(({ draft, seat, picks, end }) => {
    draft.rooks[picks.rook]!.square = picks.to;
    const next = nextSeat(seat, 2);
    if (board.cell(picks.to).row === goal(seat) || movable(draft, next).length === 0) end({ winners: [seat] });
    else draft.turn = next;
  });

export const rooks = rules.game({
  name: 'Rooks',
  players: { min: 2, max: 2 },
  setup: ({ newId }) => {
    const placed: StateOf<typeof schema>['rooks'] = {};
    for (const at of board.cells) {
      const { row } = board.cell(at);
      if (row === LAST_ROW) placed[newId()] = { seat: 1, square: at };
      if (row === 0) placed[newId()] = { seat: 2, square: at };
    }
    return { rooks: placed, turn: 1 };
  },
  moves: { move },
});

// Any shape of step works with neighbors: the cells a knight could reach from a cell.
const KNIGHT: readonly Offset[] = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
export const knightFrom = (at: string): string[] => board.neighbors(at, KNIGHT);
```

- `board.cells` and `board.cell(at).row` place the rooks in `setup`; `a1` to `e1` are row 4, the bottom.
- `board.ray(from, way)` for each of `directions.orthogonal` gives the slides; the path is cut at the first taken cell.
- `board.offset(from, way, 2)` finds the landing cell of a jump, and `board.between(from, to)` the one cell jumped over.
- The second pick's options depend on the first (`picks.rook`), so the Action Panel and a board offer only that rook's cells.
- `movable` both lists the first pick's options and ends the game when the next seat has none, so the first pick is never empty.

### A hex grid

Seats place stones on a 5 by 5 Hex board. Seat 1 wins by joining the top row to the bottom; seat 2 by joining the left column to the right.

<!-- typecheck: game src/rules/hex.ts -->
```ts
import { defineSchema, hexGrid, nextSeat, rulesFor, value, type Cell } from '@boardsmith/engine/stepped';

const SIZE = 5;
const board = hexGrid(SIZE, SIZE);

const schema = defineSchema({
  // The seat whose stone is on each cell, by cell name.
  stones: value<Record<string, number>>(),
  turn: value<number>(),
});

const starts = (seat: number, { row, col }: Cell): boolean => (seat === 1 ? row === 0 : col === 0);
const ends = (seat: number, { row, col }: Cell): boolean => (seat === 1 ? row === SIZE - 1 : col === SIZE - 1);

// Walk the seat's stones from its starting edge across neighbouring cells; it wins on reaching the far edge.
function joined(stones: Readonly<Record<string, number>>, seat: number): boolean {
  const mine = (at: string): boolean => stones[at] === seat;
  const queue = board.cells.filter((at) => mine(at) && starts(seat, board.cell(at)));
  const seen = new Set(queue);
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    if (ends(seat, board.cell(at))) return true;
    for (const next of board.neighbors(at)) {
      if (mine(next) && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

const rules = rulesFor(schema);

const place = rules
  .move({ label: 'Place a stone', who: (state) => state.turn })
  .choose('cell', ({ state }) => board.cells.filter((at) => state.stones[at] === undefined), 'Choose an empty cell')
  .apply(({ draft, seat, picks, end }) => {
    draft.stones[picks.cell] = seat;
    if (joined(draft.stones, seat)) end({ winners: [seat] });
    else draft.turn = nextSeat(seat, 2);
  });

export const hex = rules.game({
  name: 'Hex',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: {}, turn: 1 }),
  moves: { place },
});
```

- `board.neighbors(at)` on a hex grid gives the up to six cells sharing a side, so the connection walk needs no geometry of its own.
- `board.cell(at)` gives row and column for the edge tests, typed as `Cell`.
- Hex cannot end in a draw: the board always fills with one seat joined, so the `choose` never runs out of empty cells while the game goes on.
