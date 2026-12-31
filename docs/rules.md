# Writing rules

A game's rules are one TypeScript file, `src/rules/index.ts`, that imports from `@boardsmith/engine/stepped` and exports `game`. From that one file BoardSmith builds the table page, the Action Panel, the message log, each seat's view, undo, and the checks `boardsmith test` runs.

This page is the reference for that file. For the cards, hands, turn order and grids it uses, see [the standard kit](./kit.md). For the board, see [UI](./ui.md); for tests, [Testing](./testing.md).

## The shape of a game

Every rules file has four parts, in this order:

1. A **schema**: every field the game remembers, and who may see each one.
2. **Moves**: who may make each one, what they pick, and what it does.
3. Optional **steps nobody chooses** (`after`), such as dealing or passing the turn.
4. The **game**: `rules.game({ ... })`, exported as `game`.

Here is a whole game, used as the example through this page. Seats take turns playing one card, or a pair of one rank for double points, from a hand of three. The first seat to reach the target score wins; if the deck runs out first, the highest score wins.

<!-- typecheck: game src/rules/index.ts -->
```ts
import {
  cardFields,
  defineSchema,
  events,
  handOf,
  movePiece,
  nextSeat,
  perSeat,
  piece,
  rulesFor,
  standardCard,
  standardDeck,
  value,
  zone,
  type DeepReadonly,
  type Draft,
  type StandardCard,
  type StateOf,
  type TableEnd,
} from '@boardsmith/engine/stepped';

// A card on the table remembers who played it.
const playedCard = piece({ ...cardFields, by: value<number>() });

export const schema = defineSchema({
  target: value<number>(),
  turn: value<number>(),
  deck: zone(standardCard, { see: 'nobody' }),
  hands: perSeat(zone(standardCard), { see: 'owner' }),
  table: zone(playedCard),
  scores: perSeat(value<number>()),
});
export type Race = StateOf<typeof schema>;
type Read = DeepReadonly<Race>;

export type RaceEvent = { type: 'played'; cards: StandardCard[]; by: number };

const HAND = 3;
const seatsOf = (state: Read): number[] => Object.keys(state.scores).map(Number);
const held = (state: Read, seat: number): number => Object.keys(handOf(state.hands, seat)).length;
const named = (cards: readonly StandardCard[]): string => cards.map(({ rank, suit }) => `${rank}${suit}`).join(' and ');

function holdsPair(state: Read, seat: number): boolean {
  const ranks = Object.values(handOf(state.hands, seat)).map((card) => card.rank);
  return new Set(ranks).size < ranks.length;
}

// Move cards from a seat's hand to the table, and score them. Reaching the target wins at once.
function playCards({ draft, seat, end }: { draft: Draft<Race>; seat: number } & TableEnd, ids: readonly string[], points: (sum: number) => number): StandardCard[] {
  const hand = handOf(draft.hands, seat);
  const cards = ids.map((id) => {
    const { rank, suit } = hand[id]!;
    delete hand[id];
    draft.table[id] = { rank, suit, by: seat };
    return { rank, suit };
  });
  draft.scores[seat]! += points(cards.reduce((sum, card) => sum + card.rank, 0));
  if (draft.scores[seat]! >= draft.target) end({ winners: [seat], scores: draft.scores });
  draft.turn = nextSeat(seat, seatsOf(draft).length);
  return cards;
}

const rules = rulesFor(schema, { events: events<RaceEvent>() });

const playCard = rules
  .move({ label: 'Play a card', who: (state) => state.turn })
  .choose('card', ({ state, seat }) => Object.keys(handOf(state.hands, seat)), 'Choose a card to play')
  .apply(({ draft, seat, picks, emit, log, end }) => {
    const cards = playCards({ draft, seat, end }, [picks.card], (sum) => sum);
    emit({ type: 'played', cards, by: seat });
    log(`Seat ${seat} played ${named(cards)}.`);
  });

const playPair = rules
  .move({
    label: 'Play a pair',
    who: (state) => state.turn,
    when: ({ state, seat }) => (holdsPair(state, seat) ? true : 'You hold no pair'),
  })
  .chooseMany('cards', ({ state, seat }) => ({ from: Object.keys(handOf(state.hands, seat)), min: 2, max: 2 }), 'Choose two cards of one rank')
  .check(({ state, seat, picks }) => {
    const [first, second] = picks.cards.map((id) => handOf(state.hands, seat)[id]!.rank);
    return first === second ? true : 'Choose two cards of the same rank';
  })
  .apply(({ draft, seat, picks, emit, log, end }) => {
    const cards = playCards({ draft, seat, end }, picks.cards, (sum) => sum * 2);
    emit({ type: 'played', cards, by: seat });
    log(`Seat ${seat} played a pair: ${named(cards)}.`);
  });

export const game = rules.game({
  name: 'Card Race',
  players: { min: 2, max: 4 },
  options: { target: { type: 'number', label: 'Points to win', default: 40, min: 20, max: 60, step: 10 } },
  setup: ({ newId, random, perSeat: eachSeat, seats, options }) => ({
    target: options.target,
    turn: random.nextInt(seats) + 1,
    deck: standardDeck(newId),
    hands: eachSeat(() => ({})),
    table: {},
    scores: eachSeat(() => 0),
  }),
  // Pass the turn past empty hands; once every hand is empty, deal again or end the game.
  after: (draft, { random, log, end }) => {
    const seats = seatsOf(draft);
    if (seats.some((seat) => held(draft, seat) > 0)) {
      while (held(draft, draft.turn) === 0) draft.turn = nextSeat(draft.turn, seats.length);
      return;
    }
    const order = random.shuffle(Object.keys(draft.deck));
    if (order.length < HAND * seats.length) {
      const best = Math.max(...seats.map((seat) => draft.scores[seat]!));
      end({ winners: seats.filter((seat) => draft.scores[seat] === best), scores: draft.scores });
      log('The deck ran out.');
      return;
    }
    order.slice(0, HAND * seats.length).forEach((id, i) => movePiece(draft.deck, handOf(draft.hands, seats[i % seats.length]!), id));
  },
  moves: { playCard, playPair },
  derived: {
    shared: (seen) => ({ cardsLeft: seen.deck.count }),
    mine: (seen) => ({ handTotal: Object.values(seen.hands.mine).reduce((total, card) => total + card.rank, 0) }),
  },
});
```

BoardSmith finds the game by the export named `game` in `src/rules/index.ts`. `rules.game` checks the definition when the file loads: `players` must be whole numbers with `1 <= min <= max`, options must be well formed, and no work may share a move's name.

## The schema

`defineSchema` lists every field the game remembers. Every field is saved, and nothing outside the schema is: rules may not keep state in module variables. Four field kinds exist:

| Field | Holds | Who sees it |
|---|---|---|
| `value<T>()` | any JSON-safe value | everyone |
| `value<T>({ see: 'nobody' })` | the same | nobody |
| `zone(pieceKind, { see })` | pieces of one kind, keyed by id | `'everyone'` (default), `'nobody'`, `'secret'` or `'each'` |
| `perSeat(field, { see })` | one copy of a field per seat, keyed by seat number | `'everyone'` (default) or `'owner'` |

`piece({ ... })` declares a kind of piece: an object whose fields are values, zones or per-seat fields. Spread one piece's fields into another to extend it, as `playedCard` does with `cardFields`.

A `value<T>` must survive a JSON round trip: strings, finite numbers, booleans, `null`, arrays and plain objects. Optional fields are not allowed; write `| null`. A type that breaks this fails to compile with a message saying so.

### Names and kinds: a table with no board of its own

Give a piece a name and a zone a kind, and BoardSmith draws the table: each seat's own hand at the bottom, the other seats around the top, what is shared in the middle, and the legal moves highlighted. A game with neither is drawn as its fields, in words.

```ts
const card = piece({ rank: value<number>(), suit: value<string>() }, { name: ({ rank, suit }) => `${rank} of ${suit}` });

const schema = defineSchema({
  stock: zone(card, { see: 'nobody', kind: 'deck' }),
  hands: perSeat(zone(card, { kind: 'hand' }), { see: 'owner' }),
  discard: zone(card, { kind: 'pile', top: 'top' }),   // `top` is the field beside it that holds the top piece's id
  top: value<string>(),
  men: zone(man, { kind: 'grid', board: squareGrid(8, 8), at: 'square', owner: 'seat' }),
  scores: perSeat(value<number>({ kind: 'score' })),
});

rules.move({ label: 'Play a card', who }).choose('card', playable, { prompt: 'Which card?', zone: 'hands' });
```

- **`name`** is handed the piece's fields and returns the words people read: on the table, in the Action Panel and to a screen reader. It is handed the piece as each seat, or a spectator, sees it, and is sent only to those who see the piece, so a name cannot give away a face-down card. A piece with no name is worded from its fields.
- **`kind`** says how a zone is drawn. A `hand` lies face up to a seat that sees it and is a count to the others. A `deck` is a face-down stack with its count. A `pile` shows its top piece and opens to show the rest. A `grid` stands its pieces on the cells of a [kit board](./kit.md#grids): `at` is the piece's field that holds its cell (leave it out when the piece's id is its cell), and `owner` is its field that holds the seat it belongs to, whose colour it takes. A zone with no kind is drawn as a row.
- **`value<number>({ kind: 'score' })`** is drawn large. Every other value is drawn small, under its field's name in words: `goldCost` is "Gold cost".
- **`zone`** on a pick names the field its options are in, such as `'hands'`, or several, `['hands', 'market']`. The table then highlights those pieces or cells and picks one on a press, and the Action Panel calls each by its name. A pick with no `zone` is made with buttons on the table. An option of a grid may be a piece's id, a cell, or a path of cells. If each seat has a grid of its own, a cell is highlighted in all of them.

Names and kinds change only what the page draws: a board or a bot reads the same views as before.

### Keyed collections, not arrays

A zone is a `Record<string, Piece>` keyed by id, not an array. Give each piece an id from `newId()` and refer to it by that id everywhere: in picks, in other fields, in log lines. An id never changes when other pieces come and go, so a pick made against one view still names the same piece after another seat moves. An array index does not: it shifts.

`newId()` returns `"1"`, `"2"`, and so on, in order; the same seed gives the same ids. `standardDeck(newId)` uses it to key 52 cards.

### State types

- `StateOf<typeof schema>` is the plain data type of the whole state (`Race` above).
- `DeepReadonly<T>` is what `who`, `when`, picks and `check` read: nothing in it can be written.
- `Draft<T>` is what `apply` and `after` write.

In a draft, objects (zones, per-seat records, pieces) change in place: `draft.table[id] = card`, `delete hand[id]`, `draft.scores[seat]! += 2`. **Arrays are read-only values: replace them whole.** Write `draft.passed = [...draft.passed, seat]`, never `push`.

The draft refuses, with a sentence saying what to do instead: `undefined` (delete the key or store `null`), class instances such as `Map` or `Date`, non-finite numbers, and keeping a draft after `apply` returns.

### Setup

`setup` returns the whole starting state, checked against the schema's type. It receives `SetupTools`:

```ts
interface SetupTools {
  readonly seats: number;
  readonly random: Random;
  newId(): string;
  perSeat<V>(make: (seat: number) => V): Record<number, V>;
}
```

plus `options`, the values the table chose (see [Game options](#game-options)), `seatOptions`, the values each seat chose (see [Seat options](#seat-options)), and in a campaign `carried`, what the last sitting left (see [Campaigns](#campaigns-state-carried-between-sittings)). `perSeat` builds a record with one entry per seat, from 1. `after` runs once right after `setup`, so setup can leave dealing to it, as Card Race does.

### Scenarios

A table game may declare `scenarios`: named start positions to deal from in place of `setup`, such as a late position you want to test without playing up to it every time. Each is a setup function of its own, with the same tools, `options`, `seatOptions` and `carried` as `setup`, and `after` runs once after it just as it does after `setup`:

```ts
rules.game({
  // ...
  setup: ({ perSeat }) => ({ scores: perSeat(() => 0), round: 1 }),
  scenarios: {
    'Last round': ({ perSeat }) => ({ scores: perSeat((seat) => seat * 10), round: 5 }),
  },
});
```

`boardsmith dev` lists them in Table setup (see [Your game's project](./project.md#the-bar-above-the-page)), and a recording saved from one replays from it. The test kit's `table` does not start from a scenario: start a test from the position with `data`, or replay a recording saved from it (see [Testing](./testing.md)). `rules.world` does not take `scenarios`: the type check refuses them, and so do the rules when they load.

A scenario named blank or only spaces is refused when the rules load. When a table deals from a scenario, a scenario that throws, or returns data that leaves out a field the schema declares, is refused with a sentence naming the scenario (and the missing field), and the table stays as it was.

## Players and seats

Seats are numbers from 1. `players: { min, max }` says how many seats a table may have; starting with any other number is refused. Setup reads the count as `seats`.

Every rule is handed the count too: `who` and a reaction's `asks` as their second argument, `when`, each pick, `check` and `apply` in their context as `seats`, and `after` in its tools. `nextSeat(seat, seats)` from the kit gives the seat after this one, wrapping to 1.

## Moves

A move is declared with `rulesFor(schema).move(options)`, then its picks in order, then optional `check` rules, then `apply`.

<!-- motion: life-of-a-move -->
> **Life of a move.** A move goes through six steps in order: who, when, picks, check, apply and after. Seat 1 plays a pair. Who: it is seat 1’s turn. When: it may make the move now. Picks: it chooses the seven of hearts and the seven of clubs. Check: the two cards are of one rank. Apply: the cards go onto the board, which has not changed until now. After: the turn passes to seat 2. Then seat 2 makes the same move but picks a nine and a four. Check stops it there, and seat 2 is told “Choose two cards of the same rank”. Its cards go back to its hand, and the board stays just as it was.

```ts
function rulesFor(schema, options?: { phase?: K; events?: EventTypes<E> }): Rules;
```

- `phase` names a string field of the state. A move may then say which phase it belongs to; a move with no `phase` belongs to every phase. The error for a game that is stuck names the phase it is in.
- `events` declares the events `apply` may emit (see [Events and the log](#events-and-the-message-log)).

`rulesFor` is for table games. A persistent world declares its rules with `worldRulesFor` (see [Persistent worlds](./persistent-worlds.md)).

### Move options

```ts
interface MoveOptions<T, Phase> {
  readonly label: string;          // its name in the Action Panel
  readonly prompt?: string;        // its help, behind the "?" beside it in the Action Panel
  readonly group?: string;         // the heading the Action Panel lists it under
  readonly order?: number;         // where it sorts among a seat's moves, lowest first (default 0)
  readonly phase?: Phase;          // the phase it belongs to
  readonly who: (state: DeepReadonly<T>, seats: number) => number | readonly number[];
  readonly when?: (context: { state: DeepReadonly<T>; seat: number; seats: number }) => true | string;
  readonly irreversible?: string | ((context: { state: DeepReadonly<T>; seat: number; seats: number }) => string | undefined);  // why this seat may not take it back
  readonly skipsUndo?: true;       // undo passes over it (not with irreversible)
  readonly optional?: true;        // nobody is waited on for it
}
```

- **`who`** lists the seats the move is offered to now. Return `[]` for nobody. Several seats make a simultaneous choice: each seat makes its own, in any order. Naming a seat that is not at the table throws.
- **`when`** says whether a seat in `who` may make it now. A string is the reason: the move stays listed, greyed out, with that reason behind the "?" beside it. A seat not in `who`, or a move out of phase, is not listed at all.
- **`irreversible`** and **`skipsUndo`**: see [Undo](#undo).
- **`optional`** marks a move a seat may make but never has to, such as rearranging squads during another seat's turn. A bot is asked to move only for a seat with an open move that is not optional, so a seat with only optional moves open is left alone rather than asked to make them. When a required move is open too, the bot's search leaves the optional ones out, unless the rules refuse every pick of the others or the game's bot lists them in `candidates` (see [What the search considers](./bots.md#what-the-search-considers)). Mark it only on moves nothing waits for; a reaction's answers cannot be optional. The page marks a seat as the one the table waits on by the same test, so a seat with only optional moves open is not marked (see [The players](./ui.md#the-players)).

Use `when` for "yours, but not now" and `who` for "not yours". Card Race lists "Play a pair" greyed out, with "You hold no pair", so the player learns the move exists.

### Picks

There are exactly four pick kinds. Each takes a name, a function giving what may be picked, and an optional prompt:

```ts
choose(name, options: (context) => readonly V[], prompt?)                          // one of the options
choose(name, options: (context) => readonly V[], { prompt?, zone?, when?: (context & { option: V }) => true | string })  // which zone the options are in; some listed but not pickable now
chooseMany(name, options: (context) => { from: readonly V[]; min: number; max: number }, prompt? | { prompt?, zone? })  // min to max different options
number(name, range: (context) => { min: number; max: number; initial?: number }, prompt?) // a whole number from min to max
text(name, limits: (context) => { minLength: number; maxLength: number }, prompt?) // text of that many characters
```

- An option may be any JSON value: an id, a cell name, a path (an array of cells), or an object. A submitted pick must equal an option by content; key order in objects does not matter.
- There is no piece or cell pick kind: to pick a piece, `choose` its id, and say with `zone` which field it is in, so the page can name it and highlight it (see [Names and kinds](#names-and-kinds-a-table-with-no-board-of-its-own)).
- Picks run in the order declared, and **each pick's function sees the picks before it** as `picks`, typed. This is how one pick narrows the next: pick a piece, then one of that piece's destinations.
- Pick names must be unique within a move.
- A `number` pick's field opens on `initial` when its range gives one, such as `{ min: 16, max: 65, initial: 35 }` for an age; without it the field opens empty. An `initial` that is not a whole number from `min` to `max` throws, naming the move and the pick.
- A `choose` can list an option that may not be picked now, with the reason: in place of the prompt give `{ prompt, when }`, where `when` is handed the pick's context and each `option`, and returns `true` or the reason, as a move's `when` does. A survivor who remembers walls: `.choose('way', () => ['north', 'east', 'south', 'west'], { prompt: 'Which way?', when: ({ state, seat, option }) => (state.walls[seat]!.includes(option) ? 'You remember a wall that way.' : true) })`. The Action Panel shows the option greyed in its place, with the reason read with it and shown when it is pressed. The rules refuse it with that reason, and it is never a board target or a bot's pick. Use it for "listed, but not now"; a `check` refuses picks only together, once every pick is made. A `when` that returns anything but `true` or a reason in words (an empty string is no reason) throws, naming the move and the pick.
- If a pick has nothing to offer (an empty `choose`, or one whose every option `when` refuses, fewer `from` options than `min`, `min > max`), the engine throws, naming the move and the pick. Guard it in the move's `when`, as `playPair` does, or leave out the earlier choices that lead to it. A literal `[]` as a `choose`'s options is a type error that tells you to annotate it (`[] as string[]`).

An example with every kind, where later picks depend on earlier ones:

<!-- typecheck: game src/rules/picks-example.ts -->
```ts
import { defineSchema, nextSeat, perSeat, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({
  turn: value<number>(),
  coins: perSeat(value<number>()),
  lots: value<{ name: string; minimum: number }[]>(),
  bids: value<{ by: number; lot: string; coins: number; note: string }[]>(),
  retired: value<string[]>(),
});

const rules = rulesFor(schema);
const bidder = (state: { readonly turn: number }) => state.turn;

const bid = rules
  .move({ label: 'Bid', who: bidder })
  .choose('lot', ({ state }) => state.lots, 'Choose a lot')
  .number('coins', ({ state, seat }) => ({ min: 1, max: state.coins[seat]! }), 'How many coins')
  .text('note', () => ({ minLength: 0, maxLength: 40 }), 'A note for the table')
  .check(({ picks }) => (picks.coins >= picks.lot.minimum ? true : `${picks.lot.name} needs at least ${picks.lot.minimum} coins`))
  .apply(({ draft, seat, picks, log }) => {
    draft.coins[seat]! -= picks.coins;
    draft.bids = [...draft.bids, { by: seat, lot: picks.lot.name, coins: picks.coins, note: picks.note }];
    log(`Seat ${seat} bid ${picks.coins} on ${picks.lot.name}.`);
    draft.turn = nextSeat(seat, 2);
  });

const retire = rules
  .move({ label: 'Retire lots', who: bidder, when: ({ state }) => (state.lots.length >= 2 ? true : 'Two lots must be left') })
  .chooseMany('lots', ({ state }) => ({ from: state.lots.map((lot) => lot.name), min: 1, max: 2 }), 'Choose one or two lots to retire')
  .apply(({ draft, picks }) => {
    draft.lots = draft.lots.filter((lot) => !picks.lots.includes(lot.name));
    draft.retired = [...draft.retired, ...picks.lots];
  });

export const auction = rules.game({
  name: 'Auction',
  players: { min: 2, max: 2 },
  setup: ({ perSeat: eachSeat }) => ({
    turn: 1,
    coins: eachSeat(() => 10),
    lots: [{ name: 'Vase', minimum: 3 }, { name: 'Clock', minimum: 5 }, { name: 'Rug', minimum: 1 }],
    bids: [],
    retired: [],
  }),
  // The auction closes once the next bidder can afford no lot, or none is left; whoever kept the most coins wins.
  after: ({ coins, lots, turn }, { end }) => {
    if (lots.some((lot) => lot.minimum <= coins[turn]!)) return;
    const most = Math.max(...Object.values(coins));
    end({ winners: [1, 2].filter((seat) => coins[seat] === most), scores: coins });
  },
  moves: { bid, retire },
});
```

### check

`check(rule)` runs once every pick is made, with all of them, and returns `true` or the reason the picks together are refused. Several `check`s run in order; the first reason wins. Use it for rules about the combination ("two cards of one rank", "at least the lot's minimum") that no single pick's options can express.

### apply

`apply` says what the move does. Nothing changes until a seat submits the move and it is accepted. Its context:

```ts
interface ApplyContext<T, P, E> {
  readonly draft: Draft<T>;   // write the state here
  readonly seat: number;      // the seat making the move
  readonly picks: P;          // every pick, typed
  readonly random: Random;    // see Randomness
  newId(): string;
  emit(event: E, options?: { to: readonly number[] }): void;
  log(text: string, options?: { to: readonly number[] }): void;
  end(ending: GameEnding): void;  // see How a game ends
}
```

There is no `reveal` call: what a seat sees follows from the schema and where the move puts things (see [Hidden information](#hidden-information)).

### When a move is refused

A submission is refused, with the reason sent back to the seat, when: the seat is not at the table; it was made against an earlier step (see [The step guard](#the-step-guard)); the move does not exist, is out of phase, or is not the seat's; the game is waiting on a reaction or work; `when` gives a reason; a pick is not one of its options, is one its `when` refuses, or is missing; or a `check` gives a reason.

### What one move gives the page and bots

From one move declaration, with no other code:

- **The Action Panel** lists the move by `label` for each seat in `who`, sorted by `order`, greyed out with the `when` reason when it may not be made. Once started, it asks for each pick in turn with the pick's prompt (or its name, when it has no prompt): a button per `choose` option (greyed, with its reason, when `when` refuses it), checkboxes for `chooseMany`, an input for `number` and `text`. Refusal reasons show in the panel. See [UI](./ui.md).
- **A board** can highlight every option the seat may pick and start the right move from a click, because the page asks the rules for each available move's first pick. See [UI](./ui.md).
- **A bot** searches the same moves and picks. See [Bots](./bots.md).
- **`boardsmith test`** plays random games through the same moves to check hidden information and state size. See [Testing](./testing.md).

## Steps nobody chooses: after

```ts
after?: (draft: Draft<T>, tools: { seats; random; newId; emit; log; end }) => void;
```

`after` runs once after `setup` and once after every accepted move, in the same change as the move. Use it for whatever follows from the rules rather than from a choice: dealing, passing the turn past a seat that cannot play, scoring a round, starting the next phase. Card Race deals in `after`, so it deals at the start and whenever every hand is empty.

`after` does not run while a reaction or work holds the game (see [Reactions](#reactions-out-of-turn)). It runs again once the last answer is made. It does not run after a move that ends the game.

## How a game ends

**A game ends when its rules call `end`, and only then.** A move's `apply`, work's `apply` and `after` (so setup too) are each handed it:

```ts
end(ending: GameEnding): void;

type GameEnding = ({ winners: readonly number[] } | { draw: true }) & { scores?: Record<number, number> };
```

- `end({ winners: [2] })` names every seat that won. `end({ winners: [] })` means everyone lost, as when a cooperative game is lost.
- `end({ draw: true })` is a draw.
- `scores` gives every seat a number, for a game that has them: `end({ winners: [seat], scores: draft.scores })`, as Card Race does.

The game ends once the run that called `end` is done: the rest of that `apply` still changes the state and writes to the log, but `after` does not run, no seat is offered a move, no work or time limit is waited on, and the move cannot be taken back. A bot's search stops there too. The host is told who won, whatever ended it: a move, the platform's work or a time-out. Calling `end` without saying who won, naming a seat the table does not have or naming one twice, leaving a seat out of `scores`, or calling `end` twice in one run throws, naming the mistake.

`end` does not write to your state. When the board or a bot's `score` needs to know who won, keep it in a field too. The table page's ending banner reads "The game is over." and names the winners, in `boardsmith dev` and on the platform. In a test, `table(...).result()` gives what the game ended with (see [Testing](./testing.md)).

**A game nobody can move on from is an error, not an ending.** When no seat has a move it can make, no work is waiting and the rules have not called `end`, the start or the move that led there throws, naming the phase if the game has one and a greyed-out move if one is listed:

> Emptied is stuck in the phase "play": no seat has a move it can make, no work is running, and its rules have not ended it.

`boardsmith test`'s random games fail on it too. A time limit does not help: when it runs out the platform makes the idle move for a seat that could make it itself. A game that waits only on its clock, such as a pause between rounds, offers its idle move as an `optional` one.

A persistent world has its own `end()`, which takes nothing (see [Persistent worlds](./persistent-worlds.md#ending-a-world)).

## Campaigns: state carried between sittings

A campaign is a table game played over several sittings, each one starting from what the last left. Declare `carry` in `rules.game` with a parser for each part it carries and `of`, a pure function of the ended game's data that says what to carry:

```ts
carry?: {
  shared?: (stored: Json) => Shared; // the value every seat shares
  perSeat?: (stored: Json) => Mine; // each seat's own value
  of: (state: DeepReadonly<T>) => { shared: Shared; seats: Record<number, Mine> };
};
```

A parser reads a stored value back: it returns it typed, and throws a readable error when the JSON does not fit. `setup` then also gets `carried`, typed from the parsers:

```ts
carried: { shared: Shared | null; seats: Record<number, Mine | null> } | null;
```

`carried` is `null` on a campaign's first sitting, when nothing is stored yet. A seat with nothing stored, such as a guest or a bot, which have no account to keep a value for, gets `null` in `seats`. The [caravan example](https://github.com/Shufflewick/BoardSmith/blob/main/src/stepped/examples/caravan.ts) carries its supplies as `shared` and each traveller's renown as `perSeat`:

```ts
carry: {
  shared: parseSupplies,
  perSeat: parseRenown,
  of: (state) => ({ shared: state.supplies, seats: state.renown }),
},
setup: ({ perSeat, carried }) => ({
  supplies: carried === null || carried.shared === null ? FIRST_SUPPLIES : carried.shared + RESUPPLY,
  renown: perSeat((seat) => carried?.seats[seat] ?? 0),
  leg: 0,
  turn: 1,
}),
```

Write each parser as a named function taking `Json`, as the caravan does, so the types of `carried` and of what `of` returns come from it wherever `carry` sits in the definition.

The host asks for `of` once, when the game ends. A seat's value goes to that seat's account and is never sent to anyone else; seat numbers change between sittings, so the host gives each seat the value its account holds. The engine runs the parsers on both sides: a stored value that does not fit refuses the start with the parser's message, and a value `of` returns that does not fit refuses the move that ended the game. Each part, the shared value and each seat's, holds at most 8 KiB as JSON (`CARRY_MAX_PART_BYTES`); over it, the move that ended the game is refused, naming the size. To change what a game carries, read the old shape in the parser and return the new one.

A world cannot declare `carry`: its state already lasts. In a test, `table(...).carry()` gives what a sitting leaves and `table(game, { seats, carried })` starts the next from it (see [Testing](./testing.md)). `boardsmith dev` keeps what a campaign carried in `.boardsmith-dev-store.json` beside `boardsmith.json`: "New game" on an ended game starts the next sitting from it, except after a sitting dealt from a [scenario](#scenarios), which carries nothing and deals the scenario again, and `boardsmith dev --reset` forgets it.

## Game options

Options are choices a table makes before the game starts. Declare them in `rules.game({ options })`; `setup` reads the chosen values, typed:

```ts
type GameOption =
  | { type: 'number'; label: string; default: number; min?: number; max?: number; step?: number }
  | { type: 'boolean'; label: string; default: boolean }
  | { type: 'select'; label: string; default: string; choices: readonly { value: string; label: string }[] }
  | { type: 'seat'; label: string; default: 'first' | 'last' };
```

`OptionValues<O>` types each value: a number, a boolean, the union of a select's choice values, or for a `seat` option a seat number from 1. Every option needs a label, a valid default, and (for a select) at least one choice; a bad declaration throws when the rules load. A chosen value that is unknown or out of range is refused when the table starts, with a sentence naming what the option takes. An option not chosen plays at its default.

A `seat` option names the one seat that holds a role, such as the seat that plays the hunter. Its default is the first or the last seat at the table, and a chosen seat must be one the table has: a game of 3 refuses seat 4.

Options go into the published manifest from the rules; do not repeat them in `boardsmith.json`. `boardsmith dev` starts at the defaults, and its Table setup deals again with options you choose. A test can start a table with options (see [Testing](./testing.md)).

## Seat options

Seat options are choices each seat makes for itself before the game starts, such as a faction or a handicap. Declare them in `rules.game({ seatOptions })`, with the same `number`, `boolean` and `select` kinds as options. `setup` reads them as `seatOptions`, keyed by seat from 1 and typed from the declaration:

```ts
rules.game({
  // ...
  players: { min: 2, max: 3 },
  seatOptions: {
    handicap: { type: 'number', label: 'Handicap', default: 0, min: 0, max: 3 },
    faction: { type: 'select', label: 'Faction', exclusive: true, choices: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }] },
  },
  setup: ({ perSeat, seatOptions }) => ({ factions: perSeat((seat) => seatOptions[seat]!.faction), turn: 1 }),
});
```

An `exclusive` select is a choice no two seats share. It takes no `default`: the seats that picked keep their picks, and each seat that did not is given the first choice nobody holds, in seat order. So when seat 2 picks red, seat 1 gets blue. It needs a choice for each of `players.max` seats and no choice twice, or the rules refuse to load. Two seats picking the same value refuse the start. A role only one seat holds is a [`seat` option](#game-options) for the table, not a seat option.

A seat or option left out plays at its default. A start that names a seat the table does not have, an option the game does not declare, or a value the option does not take is refused with a sentence naming the seat and the option. A lesson of a tutorial starts every seat at its defaults.

Seat options reach the rules only through setup: keep what play needs in the state, as with options. They are chosen in the lobby, where everyone sees them, so the engine hides none of them. In a campaign they are chosen again for each sitting; only what [`carry.of`](#campaigns-state-carried-between-sittings) returns lasts from one sitting to the next. A world takes neither seat options nor `seat` options.

`boardsmith dev`'s Table setup shows each seat's values and deals again with the ones you choose, one row per seat. Picking a faction another seat holds there hands that seat yours. A test starts a table with `seatOptions` (see [Testing](./testing.md)).

## Derived values

`derived` computes values for the page from what each audience may see:

```ts
derived?: {
  shared?(view: SpectatorViewData): Shared;           // sent to everyone
  mine?(view: SeatViewData, seat: number): Mine;      // sent to one seat
};
```

Both read views, never the state, so a derived value cannot leak hidden information. A shared and a mine value may not share a name. The board reads them as `seat.view.derived` (see [UI](./ui.md)). Card Race derives `cardsLeft` from the deck's count, and each seat's `handTotal` from its own hand.

## The step guard

Each seat has a step number, starting at 0. Every submission carries the step it was made at. When a move is made, the mover's step goes up, and so does the step of every seat whose offered moves changed. A move or undo made at an older step is refused with "This move was made against an earlier step of the game. Look at the board again and choose again."

<!-- motion: two-players-at-once -->
> **Two players at once.** Two seats act at nearly the same moment. Each may take the last tower or plant a tree. Seat 1 asks for the tower, and seat 2 asks for it a moment later. Seat 1’s move reaches the server first, so the tower goes to seat 1 and seat 2 can no longer take it. When seat 2’s move arrives, it is refused with the words “This move was made against an earlier step of the game. Look at the board again and choose again.” Next, seat 1 plants a tree, and seat 2 plants one at nearly the same moment. Seat 1’s tree changes nothing that seat 2 is offered, so seat 2’s move still goes through.

This is what makes simultaneous moves safe: a seat's pick is never applied after the moves it was offered have changed. The page sends steps for you; you write nothing for it.

The guard watches offered moves only. Another seat's move that changes the state but not your offers leaves your step alone, so your move still goes through. When a move must only go through at the value the seat saw, such as buying at the price shown, make that value one of the move's picks and refuse it in a `check` when it no longer matches the state.

## Randomness

Use only the `random` the engine hands you, in `setup`, `apply` and `after`:

```ts
interface Random {
  next(): number;                              // from 0 up to 1
  nextInt(max: number): number;                // a whole number from 0 to max - 1
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];        // a shuffled copy
}
```

It is seeded per game and its position is saved in the state, so the same game replays the same draws. In `boardsmith dev` and in tests, every rules call runs twice and must give the same result; `Math.random`, `crypto.getRandomValues`, `crypto.randomUUID`, the clock (`Date.now()`, `new Date()`, `performance.now`), timers and the network throw with a sentence saying what to use instead.

A move that draws from `random` cannot be taken back (see [Undo](#undo)).

## Events and the message log

`apply`, `after` and work's `apply` can tell the table what happened in two ways. Neither is stored in the game state.

- **`log(text, { to })`** writes a line to the message log. With no `to`, everyone sees it, spectators included; with `to`, only those seats do. The table page shows each seat the lines meant for it, newest first, beside the players.
- **`emit(event, { to })`** sends a typed event, addressed the same way. Declare the event types once with `events<Union>()` in `rulesFor`; `emit` then accepts only that union. Carry the pieces themselves in an event, not their ids, as `RaceEvent` does.

Addressing a seat that is not at the table throws.

A board hears the events addressed to its seat through `useSeat().onEvent`, typed as `GameEvent<typeof game>` (see [Animations](./ui.md#animations)).

A private line next to a public one, from a move that puts cards face down:

```ts
log(`You laid ${named(cards)} in the crib.`, { to: [seat] });
log(`Seat ${seat} laid 2 cards in the crib.`);
```

The rules do not know the players' names. Write a seat as `Seat ${seat}` in a log line or a reason, and the page shows its player's name there, except in a world's log (see [The players](./ui.md#the-players)).

What a seat is told must not depend on what it cannot see; `boardsmith test` checks this (see below).

## Hidden information

Visibility is declared in the schema, once. The server builds each seat's view from the schema alone, and the rules never write per-seat code for it.

<!-- motion: hidden-information -->
> **Hidden information.** The server holds every card, face up, and sees every hand. Each seat is sent its own three cards. Of other hands it is sent only a number, and its page draws that many card backs. A spectator is sent only numbers. Seat 1 draws the king of hearts, and the king is sent to seat 1. Seat 2 and the spectator are sent the number 4 instead, and one more card back appears on their pages. Lifting that back on seat 2’s page shows nothing under it, because the king was never sent.

| Declaration | A seat sees | A spectator sees |
|---|---|---|
| `value<T>()` | the value | the value |
| `value<T>({ see: 'nobody' })` | nothing (the field is left out) | nothing |
| `zone(kind)` | `{ [id]: piece }` | the same |
| `zone(kind, { see: 'nobody' })` | `{ hidden: true, count }` | the same |
| `zone(kind, { see: 'secret' })` | nothing, not even a count | nothing |
| `zone(kind, { see: 'each' })` | a list of `FaceUp` then `FaceDown` entries | face up only what every seat has seen |
| `perSeat(field)` | `{ [seat]: field }` | the same |
| `perSeat(field, { see: 'owner' })` | `{ mine: its own copy, others: { [seat]: masked copy } }` | `{ others }` |

The view types are exported: `Hidden` is `{ hidden: true; count: number }`, `FaceUp<P>` is `{ faceDown: false; id: string; piece: P }` and `FaceDown` is `{ faceDown: true }`.

- Under `perSeat(..., { see: 'owner' })`, another seat's copy is masked: a zone shows as `Hidden` (its count), a value is left out. In Card Race, seat 1 sees `hands.mine` with its cards, and `hands.others['2']` as `{ hidden: true, count: 3 }`.
- A `see: 'each'` zone needs pieces with a `seenBy: value<number[]>()` field; each piece shows face up to the seats in its `seenBy`. Face-down entries carry no id and come after the face-up ones, so neither a piece's identity nor its position leaks. A spectator sees a piece face up only when every seat has it in `seenBy`.

```ts
const card = piece({ rank: value<number>(), seenBy: value<number[]>() });
const schema = defineSchema({ row: zone(card, { see: 'each' }) });
```

To show something, move it: a card moved from a hand into a `zone` everyone sees is shown to everyone. Showing a card to one seat means adding that seat to its `seenBy`.

Types keep the page from reading what a seat cannot see. They do not check the rules: `who`, `when`, pick options and log lines can still depend on hidden data. **`boardsmith test` checks this by itself.** It plays random games at the fewest and most seats, and at each position changes what each seat cannot see (re-deals hidden pieces, swaps hidden ids, swaps hidden values for others the field has held) while keeping that seat's view the same. If what the seat is offered, what it is told by a move, or whether its own move may be taken back (`irreversible`), changes, that is a leak, and the check fails naming it. It also fails a state larger than the platform's limit. See [Testing](./testing.md).

## Undo

A seat may take back **its own last move**, and then the one before, while nothing since depends on it. Other seats' moves stay in place. The table page shows an Undo button to a seat while the engine's `canUndo` lets it take its last move back. Undo works in `boardsmith dev` and on the platform. The game state never holds undo data.

The engine fences moves by itself, with no setting: a fenced move, and every earlier move by any seat, cannot be taken back. A move is fenced when it:

- drew from `random` ("Your last move led to a random draw, so it cannot be taken back."),
- showed hidden information to some seat,
- changed what another seat may do (its offered moves),
- ended the game,
- or was the platform's (work finishing, or a timer running out).

<!-- motion: undo-and-its-limits -->
> **Undo and its limits.** Two seats plan at the same time. Seat 1 places a house and a tower, and seat 2 places a tree. Once a seat has made a move, it is shown Undo. Seat 1 presses it and takes back the tower, its last move, and seat 2’s tree stays put. Then seat 1 rolls a die. Nobody can take back a die roll, so it puts up a fence, and Undo goes from both seats. Seat 1 can take back neither the roll nor the house it placed before it. The die gets only as far as the fence. Seat 2’s tree came before the roll as well, so it stops at the fence too.

An undo is also refused when another seat's later move changed what this seat may do, or would come out differently without this move.

In Card Race every move shows a hidden card and passes the turn, so no move there can be taken back. Undo matters in games where a seat makes several moves before the turn passes, or makes choices at the same time as others.

To forbid taking a move back for a reason the engine cannot see, give it `irreversible`:

```ts
const commit = rules
  .move({ label: 'Lock in your orders', who: planning, irreversible: 'Locked orders are final.' })
  .apply(({ draft, seat }) => {
    draft.locked[seat] = true;
  });
```

That seat then cannot take back this move or its own earlier ones, and is told the reason.

When whether a move stands depends on the position, give `irreversible` a function instead. It gets the same `{ state, seat, seats }` as `when`, in the position before the move (not what `apply` did), and returns the reason, or `undefined` when the move may be taken back. One move then covers both cases, instead of two moves with opposite `who`:

```ts
const march = rules
  .move({
    label: 'March',
    who: marchers,
    irreversible: ({ state, seat }) => (state.turn === seat && state.marchersInTurn === 1 ? undefined : 'A march on a shared turn stands.'),
  })
  .apply(({ draft, seat }) => {
    draft.marched[seat] = true;
  });
```

When it depends on the picks, declare it after them, where they are typed as in `check`:

```ts
const dispatch = rules
  .move({ label: 'Send a rider', who: marchers })
  .choose('order', () => ['scout', 'attack'])
  .irreversible(({ picks }) => (picks.order === 'attack' ? 'An attack stands once ordered.' : undefined))
  .apply(({ draft, seat, picks }) => {
    draft.orders[seat] = picks.order;
  });
```

A move that should never be taken back, but should not stop the seat taking back its earlier moves either, such as a vote to speed up playback, takes `skipsUndo: true` instead. Undo passes over it: the seat's Undo takes back its last move before it and leaves this one in place. If this move depends on the earlier one (it would come out differently without it), or is itself fenced, the earlier move cannot be taken back. A move takes one of `irreversible`, `.irreversible(...)` and `skipsUndo`, never two. Since the seat's earlier moves stay open to undo, `boardsmith test` fails a `skipsUndo` move that copies hidden information into view, as it does an ordinary move.

## Reactions out of turn

A reaction asks one or more seats a question out of turn, and holds the game until they answer. While it asks, every other move is listed greyed out with `Waiting on <label>.`, `after` does not run, and no timer runs. Only one reaction or work may wait at a time; two at once throws.

```ts
interface ReactionOptions<T> {
  readonly label: string;                                              // "Waiting on <label>."
  readonly asks: (state: DeepReadonly<T>, seats: number) => number | readonly number[] | null;  // null or [] = not asking
}
```

`rules.reaction(options)` returns an object whose `.move(...)` declares the answers. An answer takes every move option except `who` and `phase`: the seats `asks` names make it, in any phase. Answers go in `moves` like any other move.

<!-- typecheck: game src/rules/reaction-example.ts -->
```ts
import { defineSchema, nextSeat, perSeat, rulesFor, value, type Draft, type StateOf, type TableEnd } from '@boardsmith/engine/stepped';

const schema = defineSchema({
  turn: value<number>(),
  health: perSeat(value<number>()),
  shields: perSeat(value<number>()),
  // The seat just attacked, until the hit lands or is blocked.
  hit: value<number | null>(),
});

type Duel = StateOf<typeof schema>;

const rules = rulesFor(schema);

function land(draft: Draft<Duel>, { log, end }: { log: (text: string) => void } & TableEnd): void {
  const seat = draft.hit!;
  draft.health[seat]! -= 1;
  draft.hit = null;
  log(`Seat ${seat} was hit.`);
  if (draft.health[seat]! === 0) end({ winners: [nextSeat(seat, 2)] });
}

const attack = rules
  .move({ label: 'Attack', who: (state) => state.turn })
  .apply(({ draft, seat }) => {
    draft.hit = nextSeat(seat, 2);
    draft.turn = nextSeat(seat, 2);
  });

// The seat attacked may block while it holds a shield.
const block = rules.reaction({
  label: 'a block',
  asks: (state) => (state.hit !== null && state.shields[state.hit]! > 0 ? state.hit : null),
});

const useShield = block.move({ label: 'Block with a shield' }).apply(({ draft, seat, log }) => {
  draft.shields[seat]! -= 1;
  draft.hit = null;
  log(`Seat ${seat} blocked.`);
});

const takeHit = block.move({ label: 'Take the hit' }).apply(({ draft, log, end }) => land(draft, { log, end }));

export const duel = rules.game({
  name: 'Duel',
  players: { min: 2, max: 2 },
  setup: ({ perSeat: eachSeat }) => ({ turn: 1, health: eachSeat(() => 3), shields: eachSeat(() => 1), hit: null }),
  // A seat with no shield is not asked, so its hit lands at once.
  after: (draft, { log, end }) => {
    if (draft.hit !== null) land(draft, { log, end });
  },
  moves: { attack, useShield, takeHit },
});
```

After `attack`, if the attacked seat holds a shield, the game waits on it: that seat, whose turn it now is, sees its two answers and "Attack" greyed out with "Waiting on a block.", and `after` does not run. Each answer must change the state so that `asks` stops naming the seat; here both clear `hit`. An answer that changes nothing while `asks` still names its seat throws, since the table would wait forever. With no shield, `asks` is `null`, so `after` runs straight away and lands the hit.

## Timers and idle moves

A game can put seats on a clock. When time runs out, the platform makes a no-pick move, the idle move, for each seat still offered it.

```ts
timer?: (state: DeepReadonly<T>) => Timer<IdleMove<M>> | null;

interface Timer<Idle extends string = string> {
  readonly window: string | number;  // a new value starts the clock again
  readonly seconds: number;          // more than 0
  readonly idle: Idle;               // a move of this game that takes no picks
}
```

- `timer` returns the time limit now, or `null` for none. The clock keeps running while `window` and `idle` stay the same, and starts again when either changes, so a round number is a good window.
- `idle` must name a move with no picks; anything else is a type error.
- The idle move is made only for seats it is offered and available to. It is fenced: the seat cannot take it, or its earlier moves, back.
- No clock runs while a reaction or work holds the game.

**The platform runs the clock, and so do `boardsmith dev` and the [solo page](./ui.md#playing-solo).** At the deadline, dev makes the idle move for each seat offered it, as the platform does, then runs any work that makes due, such as a battle, whether or not a tab is open. **Run out the timer** in the dev bar, shown while a time limit is running, ends the wait early. A board reads when the time runs out from `seat.deadline` (see [The game page](./ui.md)); dev gives it the deadline the platform would. Dev starts the clock again for a new game, an edited state, saved rules and a move played from one you went back to in the move list, and a deadline from before never runs out the new one. No clock runs while the table stands at an earlier move.

## Platform-run work

Work is long computation, such as a battle simulation, that the platform runs while every move waits, then applies as a move no seat can make.

```ts
rules.work({
  label: string;                                             // "Waiting on <label>."
  input: (state) => I | null;                                // non-null: the game waits on this work
  advance: (input: I, progress: G | undefined) => { progress?: G; result?: R };  // one bounded unit
  apply: (context: { draft; result: R; seats; random; newId; emit; log; end }) => void;
})
```

- While `input` returns a value, every move is paused, no timer runs and `after` does not run.
- `advance` does one bounded unit from the input and the progress so far (`undefined` the first time), returning `{ progress }` to go on or `{ result }` when done. The platform calls it repeatedly; it stops work that has not finished after 1,000 units, so keep units large enough.
- `apply` writes the result into the state, or ends the game with it. Then `after` runs, unless the game has ended. The result's move is fenced, so nothing before it can be taken back.
- Register work in `rules.game({ work: { name: work } })`. A work's name may not be a move's name.

<!-- typecheck: game src/rules/work-example.ts -->
```ts
import { defineSchema, perSeat, rulesFor, value, type DeepReadonly, type StateOf } from '@boardsmith/engine/stepped';

const schema = defineSchema({
  round: value<number>(),
  troops: perSeat(value<number>()),
  ready: perSeat(value<boolean>()),
  battle: value<{ round: number; troops: number[] } | null>(),
  wins: perSeat(value<number>()),
});
type Skirmish = StateOf<typeof schema>;

const ROUNDS = 3;
const SEATS = [1, 2];
const rules = rulesFor(schema);
const deploying = (state: DeepReadonly<Skirmish>): number[] => (state.battle === null ? SEATS.filter((seat) => !state.ready[seat]) : []);

const deploy = rules
  .move({ label: 'Deploy', who: deploying })
  .number('troops', () => ({ min: 1, max: 5 }))
  .apply(({ draft, seat, picks }) => {
    draft.troops[seat]! += picks.troops;
  });

const ready = rules.move({ label: 'Ready', who: deploying }).apply(({ draft, seat }) => {
  draft.ready[seat] = true;
});

// Each tick, the side with fewer troops loses two and the other loses one.
const battle = rules.work({
  label: 'the battle',
  input: (state) => state.battle,
  advance: (input, progress: { readonly left: readonly number[] } | undefined) => {
    const { left } = progress ?? { left: input.troops };
    if (left.some((troops) => troops <= 0)) return { result: { winner: left[0]! > left[1]! ? 1 : left[1]! > left[0]! ? 2 : 0 } };
    return { progress: { left: left.map((troops, i) => troops - (troops >= left[1 - i]! ? 1 : 2)) } };
  },
  apply: ({ draft, result, log, end }) => {
    if (result.winner !== 0) draft.wins[result.winner]! += 1;
    log(result.winner === 0 ? `Round ${draft.round}: a draw.` : `Round ${draft.round}: seat ${result.winner} won.`);
    draft.battle = null;
    if (draft.round === ROUNDS) {
      const most = Math.max(...SEATS.map((seat) => draft.wins[seat]!));
      const winners = SEATS.filter((seat) => draft.wins[seat] === most);
      end(winners.length === 1 ? { winners, scores: draft.wins } : { draw: true, scores: draft.wins });
      return;
    }
    draft.round += 1;
    for (const seat of SEATS) {
      draft.ready[seat] = false;
      draft.troops[seat] = 0;
    }
  },
});

export const skirmish = rules.game({
  name: 'Skirmish',
  players: { min: 2, max: 2 },
  setup: ({ perSeat: eachSeat }) => ({ round: 1, troops: eachSeat(() => 0), ready: eachSeat(() => false), battle: null, wins: eachSeat(() => 0) }),
  after: (draft) => {
    if (SEATS.every((seat) => draft.ready[seat])) draft.battle = { round: draft.round, troops: SEATS.map((seat) => draft.troops[seat]!) };
  },
  timer: (state) => (deploying(state).length === 0 ? null : { window: state.round, seconds: 30, idle: 'ready' }),
  moves: { deploy, ready },
  work: { battle },
});
```

Here both seats deploy at the same time on a 30-second clock; a seat that has not readied when time runs out is readied by the platform. Once both are ready, `after` sets `battle`, the game waits on the work, and the platform fights it and applies the result. The third battle ends the game.

**`boardsmith dev` runs work as the platform does**: as soon as the game waits on it, unit by unit to its result, which it applies as a step in the move list. Test work by doing what the platform does, with three functions from `@boardsmith/engine/stepped`: `due(game, state)` names the work the game waits on, `advance(game, { work, input, progress })` runs one unit of it, and `finish(game, state, { work, input, result })` applies the result.

## Not covered here

- Persistent worlds (`rules.world`, partitions, `hint`): see [Persistent worlds](./persistent-worlds.md). On a table, a move's `hint` does nothing.
- Bots (`bot` on `rules.game`): see [Bots](./bots.md).
- Tutorials (`tutorial` on `rules.game`): see [Tutorials](./tutorials.md).
- The board and the Action Panel: see [UI](./ui.md).
- The test kit and `boardsmith test`: see [Testing](./testing.md).
