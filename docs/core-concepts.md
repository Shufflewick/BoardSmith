# Core Concepts

This document explains the fundamental concepts and architecture of BoardSmith.

## Overview

BoardSmith uses a hierarchical element tree to represent game state, with a clear separation between:
- **Actions** (what players do) - high-level, game-specific, defined with `Action.create(...)`
- **Element mutation** (how state changes) - direct property/tree mutation inside an action's `execute` callback; there is no generic replayable command layer

## Element Tree

Games are represented as a tree of `GameElement` objects:

```
Game (root)
├── Board/Grid/Deck (Spaces - containers)
│   ├── Piece/Card (game pieces)
│   └── More spaces...
├── Player Hands (Spaces)
└── Pile (removed elements)
```

The pile sits outside the tree. It is saved with the game, so a removed card
or captured piece is still there after an undo or a reload, and a reference to
it (an attribute, an action's choice, a flow variable) finds the same element.
No seat's view shows the pile, not even how many elements it holds, so a card
cut from a hidden deck stays unseen. A reference to a removed element is written
into a view without its place in the pile, so it does not tell a seat how many
elements were removed before it either.

So in a seat's view, and in a bot's search, which plays from its seat's view, a
reference to a removed element reads as `undefined`. Rules a bot runs must not
read a removed element through a reference, or must handle `undefined`. Keep
anything players should see, such as a face-up discard pile, in a space of your
own.

### Element Types

| Class | Purpose | Example |
|-------|---------|---------|
| `GameElement` | Base class (never instantiate directly) | - |
| `Space` | Container for other elements | Board, pile, zone |
| `Deck` | Stack of cards (shuffleable) | Draw pile, discard |
| `Hand` | Player's private cards | Player's hand |
| `Grid` | Square grid | Chess/checkers board |
| `HexGrid` | Hexagonal grid | Hex game board |
| `Piece` | Physical game piece | Checker, stone |
| `Card` | Playing card | Standard deck card |

### Creating Elements

Elements are created as children of other elements:

```typescript
// In your Game constructor
class MyGame extends Game<MyGame, MyPlayer> {
  constructor(options) {
    super(options);

    // Register element classes (required for serialization)
    this.registerElements([Card, Hand, Deck, Board]);

    // Create elements as children of the game
    this.deck = this.create(Deck, 'deck');
    this.board = this.create(Board, 'board');

    // Create cards inside the deck
    for (const suit of suits) {
      for (const rank of ranks) {
        this.deck.create(Card, `${rank}${suit}`, { suit, rank });
      }
    }
  }
}
```

### Element Operations

```typescript
// Query elements
const card = deck.first(Card);              // First card
const cards = deck.all(Card);               // All cards
const count = deck.count(Card);             // Count cards
const aceOfSpades = deck.first(Card, c => c.rank === 'A' && c.suit === 'S');

// Move elements
card.putInto(hand);                         // Move card to hand
card.putInto(hand, { position: 'first' }); // Put at beginning

// Remove elements
card.remove();                              // Remove from game, into game.pile

// Create elements
const stone = cell.create(Stone, 'stone-1', { player });

// Shuffle (Deck only)
deck.shuffle();

// Element ordering
deck.setOrder('stacking');                  // Last in, first out
```

### Grid Cells by Coordinate

A `Grid` or `HexGrid` looks the cell at a coordinate up rather than searching
for it, when the query names a cell class and exactly the grid's two
coordinate attributes (`$rowCoord`/`$colCoord`, or `$qCoord`/`$rCoord`, which
default to `q` and `r`):

```typescript
board.first(Square, { file: 4, rank: 2 });  // a lookup
board.first(Square, { file: 4 });           // a search, as any other query
```

**The rule:** a cell's coordinates do not change while it is in its grid, and
cells are the grid's direct children. To give a cell new coordinates, take it
out of the grid, change them, and put it back:

```typescript
cell.reparent(holding);
cell.q = 5;
cell.reparent(board);
```

Development mode checks every lookup against a search of the grid and throws,
naming the grid and the coordinates, when a cell was re-addressed in place.
Production trusts the rule (#632).

### Custom Element Classes

Extend base classes to add game-specific properties:

<!-- typecheck: game src/rules/elements.ts -->
```typescript
import { Card as BaseCard, Piece as BasePiece } from 'boardsmith';

export class Card extends BaseCard {
  suit!: 'H' | 'D' | 'C' | 'S';
  rank!: string;

  get value(): number {
    const values: Record<string, number> = { 'A': 1, 'J': 11, 'Q': 12, 'K': 13 };
    return values[this.rank] ?? parseInt(this.rank);
  }
}

export class CheckerPiece extends BasePiece {
  isKing: boolean = false;

  promote(): void {
    this.isKing = true;
  }
}
```

## Visibility System

Control what each player can see.

### Element Visibility

```typescript
// Make contents visible to everyone
deck.contentsVisible();

// Hide contents from everyone
deck.contentsHidden();

// Only owner can see contents
hand.contentsVisibleToOwner();
```

### Attribute Visibility

`static visibleAttributes` whitelists which attributes of an element are sent
to non-owners (players other than the element's effective owner, and
spectators). When declared, every attribute NOT in the list is redacted from
the game view for everyone except the owner. When left `undefined` (the
default), every attribute stays visible to everyone — this is public-by-default,
so existing custom attributes keep working with zero configuration.

```typescript
class Card extends BaseCard {
  suit!: Suit;
  rank!: Rank;
  secretValue!: number;  // Redacted from non-owners' game view

  // Non-owners only ever see suit and rank; secretValue is stripped server-side
  static visibleAttributes = ['suit', 'rank'];
}

class MyPlayer extends Player<MyGame, MyPlayer> {
  score = 0;
  secretPlan = '';     // only this seat sees it

  // A player's name, seat, colour and status are sent anyway; list only your own.
  static visibleAttributes = ['score'];
}
```

**A player's identity is never the list's to withhold.** A `Player` always
sends its `name`, `$type`, `seat`, `color`, `colorLabel` and `status` to every
seat, whatever its `visibleAttributes` says, so an opponent's name and colour
stay on the table and a field the engine adds to `Player` later reaches every
seat without each game re-listing it. A player's list names only your game's
fields, and naming one of the identity fields in it is refused with an error
that says which.

On every other element the list governs every attribute it sends, the
engine-defined ones included: leave `player`, `row`, `column` or `$image` out
and other seats are not told the owner, the position or the artwork.

This is attribute-level redaction, not element-level hiding — the element
itself (and its whitelisted attributes) is still present in the view. To hide
an entire element or an entire zone's contents, use the element/zone
visibility controls below instead.

**A hidden ELEMENT withholds everything, not just the non-whitelisted.** An
element the view cannot see (`showOnlyTo` / `hideFrom`, or any child of a
hidden, count-only or owner-only zone, unless its own visibility shows it to
that seat) is replaced by a placeholder carrying
its `$type`, its face-down artwork and nothing else. Every game attribute it
would have carried is withheld on restore, the whitelist included: a
whitelisted attribute is one non-owners may see ON A VISIBLE ELEMENT, and it
never rode the wire for a placeholder. What the placeholder does carry stays
known and unforgeable, so a search can still see that a card is in a
particular hand without seeing what it is.

**A grant reaches through a concealed zone's hidden children (#961).** A card
whose own visibility shows it to a seat (`addVisibleTo`, `showOnlyTo`,
`showToAll`) is sent to that seat even when it sits below a hidden child of a
hidden, count-only or owner-only zone, such as a card in a box in a
`contentsHidden()` deck. It arrives as a child of that zone, after the zone's
placeholders (a `contentsHidden()` zone has none), and the containers between
are not sent at all: no id, name or count. A zone that sends placeholders
(count-only, owner-only, `hideContentsFrom`) also sends its `childCount`
(#1208), which tells the seat how many of the cards after the placeholders sit
inside a hidden child, so with one hidden child the seat knows which child
holds them. A `contentsHidden()` zone sends no count, so there the seat cannot
tell. A card directly in the zone keeps its own place among the
placeholders (#758). Below a hidden child, only an element's OWN grant counts:
a rule it inherits from a zone in between (`contentsVisible()`,
`hideContentsFrom(3)` on a box in the deck) sends nothing, since that box is
hidden from the seat. A granted element there with a zone rule of its own
applies it to its contents as usual: a granted `Deck` arrives with its
placeholders and `childCount`, a granted box with `contentsVisible()` with its
contents. One with no zone rule of its own carries only its own granted
contents, since the rule they inherit sits on a hidden box. For the same
reason an owner rule there (`showToOwner()`, `contentsVisibleToOwner()`,
`visibleAttributes`) finds the owner only through elements the seat is sent:
an element's owner is its own `player`, or its parent's owner when the seat is
sent the parent, never the owner of the hidden box or of anything above it.
So no seat learns who owns that box, and none is shown another seat's
owner-only content (#1209). An element there with no `player` on itself or on
a sent element between it and the hidden box therefore has no owner in any
seat's view: even its real owner is not shown what that rule would show them.
Give it a `player` to show its owner. No catalogue game is affected, as their owner
rules are only on top-level hands.
`isVisibleTo(seat)` follows the same rule, so it is true exactly when the
seat's view carries the element. Outside a concealed zone, nothing below an
element hidden from the seat is sent, granted or not. A shuffle clears every
grant below what it moves (#962).

**A card in a zone a seat cannot see is named to that seat by a placeholder id
(#715).** The board view, the pick candidates and the reading of what the seat
sends back all take it from one place (`src/engine/element/seat-placeholders.ts`),
so the board and the action panel always agree on which card is which.

- **Stable while its pile is untouched, and the seat's own.** A card keeps
  its placeholder until its pile is shuffled (`shuffle()`, which also clears
  grants, #962) or a card enters or leaves the pile; then every card in that
  pile gets a new one, everything the cards hold included, since a pick names
  a hidden element at any depth. A pile here is a place some seat cannot see
  into: a hidden, count-only or owner-only zone, or anything under a hidden
  element. A
  move into such a pile reissues the whole destination pile, a move out of one
  reissues every card left in the source, and a move within one reissues it
  too, since the placeholders are sent in pile order and a kept id would show
  where the card went. So no seat can follow a face-down card through a
  shuffle, a deal or an insert at a secret position, nor tell from the ids
  left which card was drawn. A pile nothing entered or left keeps its ids
  through moves elsewhere. Each seat has its own placeholder for the same
  card, so placeholders cannot be compared between seats.
- **Never a real id.** A placeholder is a negative number, and a real id never
  is. It is the card's token run through a cipher keyed for that seat alone and
  derived from the game's secret id key (#447, #482). Without that key a
  placeholder says nothing about the card's id. The token is the card's id
  until a reissue gives the card a fresh one, minted from the creation counter
  like an id. The token is stored on the element (`placeholderToken` in its
  full serialization, never in a seat's view), so snapshots, checkpoints, undo
  and a world's stored partitions all keep it.
- **Picks use it.** A `chooseElement` or `chooseFrom` candidate the seat cannot
  see goes out under the id the seat's board carries for it, with a neutral
  label such as "Card #1", even when the selection has its own `display`
  (#1293, see `actions-and-flow.md` § "Text a player reads never names a card
  they cannot see"). A card in
  a `contentsHidden()` zone, which the board does not draw at all, is offered
  the same way, so a blind pick from a hidden pile works and its real id is
  never sent.
- **Read back, or refused, where the seat's move enters.** A seat's action,
  selection step and choices request, and a world command and pick, read the
  seat's placeholders back into real cards before anything else sees them.
  Bot moves come in through the same action op. A placeholder whose card has
  since been reissued or moved out of the seat's sight is refused, never
  retargeted to the card now in that place, and
  so is another seat's placeholder and the real id of a card the seat only
  knows by placeholder. Each is refused exactly as a card that is not there.
  A placeholder is read only under the seat that sent it: two seats' numbers
  can coincide, and then each names that seat's own card. Picks the server
  already holds, such as the earlier picks of a pending action, are not seat
  input and are not read this way.
- **What keeps its real id.** A card hidden only by its own visibility
  (`showOnlyTo`, `hideFrom`) on a table the seat can see keeps its real id, so
  a flip animates. A seat may name it by that id.
- **What it costs.** One number on each element that has been shuffled or
  reissued since it was created, and one creation-counter value per element
  in each hidden pile a move touches, what the cards hold included
  (`docs/state-size.md` bounds it). A seat
  shown any placeholder now gets a view of its own when one update goes out to
  many seats (`projectionSignaturesFor`), where before seats with the same
  visibility shared one encoded view.

**The game ROOT redacts the same way.** Declare `static visibleAttributes` on
your `Game` subclass and every root field outside the list is withheld from
every seat, on the wire and on restore. Fields the ENGINE owns on the root
(`phase`, `settings`, `tutorialProgress` and the rest) are never swept up by
that list, and naming one in it is refused: their audience is the engine's to
decide, and it narrows the per-seat ones itself.

```typescript
class MyGame extends Game<MyGame, MyPlayer> {
  static visibleAttributes = ['round'];  // every other root field is withheld

  round = 1;
  mapSeed = '';       // reading this in another seat's view throws
}
```

**A withheld attribute holds nothing, and says so.** A redacted view is not
only a wire payload: a bot's MCTS search restores its own seat's view as a
live game and computes moves against it, for every seat the flow is awaiting.
So an attribute the view withheld comes back with no value at all — reading it
throws `RedactedAttributeError` rather than quietly handing back whatever the
class field was initialized to. `0` is a real square, `[]` is a real empty
hand, and a search that reasons from either is confidently describing a world
that does not exist.

Ask before you read anything a rule may have to evaluate for another seat:

```typescript
.chooseFrom('steal', {
  choices: (ctx) => {
    const rival = ctx.game.getPlayer(otherSeat)!;
    if (rival.isAttributeRedacted('pack')) return [];  // nothing to offer
    return rival.pack;
  },
})
```

`element.redactedAttributes` lists everything withheld from this copy. In the
authoritative game nothing is ever redacted, so these read `false` and `[]`
there and the guard costs nothing.

An unguarded read inside move enumeration is not a crash: `RedactedAttributeError`
is a `NotSimulableError`, so the action simply contributes no move for that
seat (with a dev warning naming the action and the attribute) — the honest
answer, rather than a move scored against an invented value. Making the action
searchable again means deriving its `condition`, `choices`, `disabled` and
`validate` from public information, or guarding as above.

### Computed (Per-Seat) Attributes

`static visibleAttributes` is a whitelist over attributes the element **already
stores**. That is the wrong shape for a value whose visibility depends on a
fact that can change: the value has to be stored already-gated, and every write
path that can change the gating fact has to remember to re-derive it. Miss one
path — another character takes the item, an event destroys it — and the stale
gated value is served until that seat happens to issue a command that rewrites
it.

`static seatAttributes` computes the value instead, when the element is
serialized **for a seat**:

```typescript
class Character extends Space<MyGame> {
  cell = 'AB-2';          // real state, always stored

  static seatAttributes = {
    // Present only while this character is carrying a GPS unit.
    coordinates: (character: Character) =>
      character.first(Gps) ? character.cell : undefined,

    // The receiving seat is the second argument (null for a spectator).
    ownReading: (character: Character, seat: number | null) =>
      character.player?.seat === seat ? character.reading : undefined,
  };
}
```

What the hook guarantees:

- **Evaluated at projection time, per receiving seat.** Every per-seat view
  goes through one serializer (`Game.toJSONForPlayer`, and the batched
  `toJSONForPlayers` under it), so a derivation runs for every view a seat can
  receive — a table's player view, a `createSeatSnapshot`, a bot's redacted
  clone, and a world's `viewsFor`.
- **Never stored.** `toJSON()` (checkpoints, storage, a world's partitions)
  carries no derived attribute, and a restore of a per-seat view does not turn
  one back into a stored field. There is nothing to keep in step, so there is
  nothing to go stale.
- **`undefined` means absent.** That is how a gate closes: the attribute is
  simply not in that seat's view.
- **The derivation is the gate, so `visibleAttributes` does not filter it.** It
  already knew the seat; running it through a whitelist written for stored
  attributes would only make you declare the same name twice.
- **Nothing derives for an element the seat cannot see.** A hidden element is a
  placeholder, and a placeholder carries no derived attributes.

And what it refuses, loudly, at projection time:

- a derived name the element also stores, or one the engine owns (`name`,
  `player`, `$image`, …) — two sources for one attribute is the hazard this
  removes;
- a derivation that throws — the error names the class, the attribute and the
  receiving seat;
- a derived value JSON cannot carry (a function, a symbol, a bigint) — the
  error names the path inside the returned value.

A derivation runs while state is being serialized: read state and return a
value, never write.

## Actions and State Mutation

BoardSmith separates player intent (actions) from state mutation (direct
element-tree writes). There is no generic replayable command layer between them.

### Actions (High-Level)

Actions are what players do - game-specific operations with prompts, selections, and validation:

```typescript
const moveAction = Action.create('move')
  .prompt('Move a piece')
  .chooseElement('piece', { filter: p => p.player === ctx.player })
  .chooseElement('destination', { filter: c => c.isEmpty() })
  .execute((args, ctx) => {
    args.piece.putInto(args.destination);  // Mutates the tree directly
  });
```

### State Mutation (Direct, Not Command-Based)

Element methods like `putInto()`, `remove()`, `shuffle()`, and property
assignment (`player.score += 10`) mutate the live element tree directly and
record nothing. There is no per-operation generated-object layer behind them,
and elements have no generic attribute-setter method — assign properties
directly instead (e.g. `card.faceUp = true`).

### How State Actually Travels: Snapshots, Not Replay

BoardSmith is **state-authoritative**: the source of truth is the current
element tree, not a log of operations that produced it.

- **Networking**: Each player receives a filtered JSON view (`createPlayerView`)
  derived from the live tree, not a stream of commands.
- **Persistence / restore**: `runner.fromSnapshot()` restores a game directly
  from a captured snapshot (tree state + flow state + RNG state) — it does
  NOT replay commands or actions to rebuild state. This is deliberate: replaying
  an incomplete or ambiguous history was a real source of bugs in earlier
  designs (mis-positioned flow state on restore).
- **Undo**: Undo/redo, where supported, works from captured snapshots of prior
  states, not by reversing a command log. In a simultaneous step declared
  `seatUndo: true`, a seat's undo puts back only its own `Player`, as it was
  saved before the action, and leaves every other seat's state as it is: still
  a restore, of the part of the game that seat alone owns, and of the board
  elements a `.seatUndoable()` action changed (#1787).
- **What a restore cannot carry**: saved state is plain data, so anything that
  is not (a frozen object, for one) comes back without it. An element class
  re-applies such a thing in `protected override afterRestore()`, which runs on
  every element each time a restore rebuilds it (cold restore, undo, rewind, a
  bot's search copy, a world partition adopted from storage). It runs last,
  once the whole restored tree is decoded and the turn order and random state
  are back, and in a bot's search copy once its `determinize` sampler has filled
  in the hidden values, so those come back frozen too (in a world, a reference
  into a partition that is not resident stays unresolved). It must not change a
  saved value, and in a per-seat copy it asks `isAttributeRedacted(key)` before
  reading an attribute the seat may not have been told:

  ```typescript
  class Page extends Space<MyGame> {
    data: PageData | null = null;
    protected override afterRestore(): void {
      // deepFreeze is the game's own helper.
      if (!this.isAttributeRedacted('data') && this.data) deepFreeze(this.data);
    }
  }
  ```
- **Security**: Direct manipulation is prevented because players only ever
  call actions (validated, server-side) — never touch element methods
  themselves — not because of a command-layer indirection.

### Best Practices

```typescript
// DO: Mutate elements directly inside action execute functions
.execute((args, ctx) => {
  card.putInto(hand);
  player.score += 10;
});

// DON'T: Bypass actions for player-driven operations
```

## Player System

### Custom Player Classes

```typescript
// Declare extra fields with initializers — do NOT define a constructor.
// The engine instantiates players from `playerCount`, so a custom Player
// just adds the per-player state it needs.
export class MyPlayer extends Player<MyGame, MyPlayer> {
  hand!: Hand;                                          // Assigned in the Game constructor
  score: number = 0;                                    // Auto-serialized to gameView
  abilities: Record<string, number> = { reroll: 1 };   // Auto-serialized
}
```

Player-owned elements (like each player's `hand`) are created in the **Game** constructor, which loops over the already-instantiated `this.players`:

```typescript
class MyGame extends Game<MyGame, MyPlayer> {
  constructor(options: GameOptions) {
    super(options);

    for (const player of this.players) {
      player.hand = this.create(Hand, `hand-${player.seat}`);
      player.hand.player = player;
      player.hand.contentsVisibleToOwner();
    }
  }
}
```

> **Auto-serialization**: Public properties (like `score`, `abilities`) are automatically included in the game view sent to the UI. You do NOT need to override `toJSON()` for simple properties. Properties starting with `_` are private and not serialized.

### Player Properties

- `seat`: 1-indexed seat number (Player 1 has seat 1)
- `name`: Display name
- `game`: Reference to the game instance

### Accessing Players

```typescript
// In game class
this.players                    // Array of all players
this.getPlayer(1)               // First player (by seat, 1-indexed)
this.getPlayer(2)               // Second player
this.currentPlayer              // Player whose turn it is

// In action context
ctx.player                      // Current action's player
ctx.game.currentPlayer          // Current player from game
```

### Player Colors

Players automatically receive a `color` property from the engine's color palette:

```typescript
// In rules code
const myColor = player.color;  // '#e74c3c'

// In UI via gameView
const playerColor = gameView.players[playerSeat - 1].color;
```

The engine assigns colors from `DEFAULT_COLOR_PALETTE` based on seat order. It holds 16
entries — the maximum seat count any BoardSmith host supports — so a game never has to
supply its own palette just to reach a higher player count. To give players your own
colours, declare `colorPalette` in `boardsmith.json`; [Color Palette](#color-palette) below
says why a colour list declared in code is not enough.

## Game State Serialization

BoardSmith automatically handles serialization for:
- Network transmission
- State persistence
- Replays

### Registering Elements

All **custom** element classes must be registered:

```typescript
this.registerElements([Card, Hand, Deck, Board, Piece]);
```

Built-in framework classes (`Die`, `Card`, `Piece`, `Hand`, `Deck`, `DicePool`,
`Grid`, `HexGrid`, ...) are auto-registered — you never need to list them
yourself, and polymorphic queries against a built-in base class (e.g.
`dicePool.all(Die)`) work without registration. You only register classes
*you* define, including subclasses of a built-in (e.g. `class IngredientDie
extends Die`). `startFlow()` validates this for you: if your flow queries an
element class that was never registered, it throws with the exact
`registerElements([...])` call to add. See
[Common Pitfalls #7](./common-pitfalls.md#7-element-class-registration).

### State Snapshots

Use utility functions from `boardsmith/runtime` for state snapshots:

<!-- typecheck: game src/snapshots.ts -->
```typescript
import type { Game } from 'boardsmith';
import { createSnapshot, createPlayerView } from 'boardsmith/runtime';

export function snapshots(game: Game, playerSeat: number) {
  // Get complete state snapshot
  const snapshot = createSnapshot(game, 'my-game');

  // Get player-specific view (with visibility applied)
  const playerView = createPlayerView(game, playerSeat);

  return { snapshot, playerView };
}
```

### Player Views

Each player receives a filtered view of the game state:
- Elements inside hidden zones are redacted to a minimal shape (id/className +
  safe layout attributes only); non-owners never see their real attributes
- A declared `static visibleAttributes` whitelist further redacts individual
  attributes on visible elements for non-owners, and on the game root redacts
  the game's own root fields (see Attribute Visibility above)
- A declared `static seatAttributes` adds attributes COMPUTED for the receiving
  seat from live state (see Computed (Per-Seat) Attributes above); they are
  never stored, so they cannot be served stale
- Private zones of other players are hidden via `contentsHidden()` /
  `contentsVisibleToOwner()`
- Server-side information is stripped

### Element Ids Carry No Count

Every element has a numeric `id` that never changes and that every view,
selection, message and animation refers to it by. In a table game the id is
**opaque**: the game's creation counter run through a block cipher under a
64-bit key the engine mints for that game from the platform's cryptographic
random source. Ids are unique whole numbers from 0 to 2^32 - 1. What they are
not is ordered: a seat cannot tell from the ids it sees which element was
created first, or how many elements were created where it could not see them.
Creating elements in a hidden zone is therefore safe (#447).

The key is deliberately NOT derived from the seed. The game root's id is in
every seat's view, so a key a player could guess could be checked against it
offline, and a host's seed may be short: a 32-bit seed is searched in under an
hour. The key is recorded with the game's constructor options
(`GameOptions.elementIdKey`, carried in `snapshot.gameOptions`), so every
restore, undo checkpoint and bot search mints the same ids, and it is never
sent to a seat. Keep it as secret as the snapshot itself.

A host must never accept the key, or the seed, from a player. The engine's own
options (`ENGINE_OWNED_GAME_OPTION_KEYS`: `seed`, `elementIdKey`,
`playerCount`, the palette, ...) are minted by the engine or the host; what a
player chooses is limited to the options the game declared
(`boardsmith.json`'s `gameOptions`), and `selectGameOptions` in `boardsmith/session`
is the one way such a choice is admitted: it refuses an undeclared key, a
host-owned key and a value of the wrong type, fills every option left out with
its declared default, and returns a `GameOptionSelection`, which is the only thing the `boardsmith dev` host's
lobby and `createHeadlessSession` take as a player's choice. The stateless executor refuses `elementIdKey` on a `start` op
outright, since a new game mints its own. A host that assembles a game's
options itself must keep a client's object out of them, or hand it to
`selectGameOptions` first. An option declared `designerOnly` is refused there
too: only `boardsmith simulate` and the dev host set one (see "Designer-only
options" below).

Two consequences:

- Never read anything into an id beyond identity: do not sort by it, compare
  it with `<`, or do arithmetic on it. Keep creation order in an attribute of
  your own when a rule needs it.
- The same seed no longer gives the same ids: two games from one seed shuffle
  alike but number their elements differently. A test that needs the same ids
  twice passes the same `elementIdKey` (16 hex digits) to both, and a saved
  state restores only into a game built with the key it was minted under; the
  restore refuses any other.

A world's ids are opaque too (#482), under a key its HOST keeps rather than
one the engine mints: a world outlives every process that runs it and keeps no
snapshot, so the host mints the key once when it creates the world
(`mintWorldElementIdKey` from `boardsmith/world`, 24 hex digits), stores it
with the world, and passes it on every wake (`createWorld`'s `elementIdKey`,
or `GameOptions.elementIdKey` for a world game built directly, which refuses
to construct without one). A world's cipher has a 48-bit block, so its ids run
from 0 to 2^48 - 1. See [persistent worlds](./persistent-worlds.md), "A
world's ids are keyed by a secret its host keeps".

The seed still has to be unguessable for a different reason: it decides every
shuffle and roll, so a host that hands the engine a guessable seed lets a
player predict them. A host should supply at least 128 bits from a
cryptographic random source. The generator is ChaCha20 keyed by SHA-256 of
the whole seed (#483), so every bit of the seed counts and its draws cannot be
recovered by searching a small state space.

### Secret Moves in a Simultaneous Step

In a simultaneous step a seat may act in secret: its move changes only what
that seat may see (an attribute withheld by `visibleAttributes`, a card in its
own hidden hand). Hiding the change is not enough on its own. If every move
sent every seat a fresh state, a seat whose board did not change would still
learn THAT someone moved, and when.

So BoardSmith's hosts never push a seat or a spectator a state identical to
the last one it was sent (#487). `SnapshotSessionHost`, which every host
runs (`boardsmith dev` and `createHeadlessSession` included), compares per seat
and hands its adapter only the views that changed. Two parts of the payload
are compared specially:

- A send time stamped on every push does not count as a change. It moves only
  when something else does.
- Animation events count only when the seat has not been sent them. The engine
  empties its animation buffer at the start of every move, so another seat's
  move emptying it is not news. An event sent with `animateTo` reaches only its
  audience; a public `animate()` reaches every seat, and so tells every seat
  that someone moved. If a secret move animates at all, use `animateTo`.

Animation event ids carry no count either: each seat (and the spectator)
numbers only the events it is sent, so another seat's private animations
leave no gap in its ids (#489). So an id means something only beside the seat
it was numbered for, and every state says which seat that is
(`PlayerGameState.viewerSeat`, 0 for a spectator). A page that changes seat
(the dev host's follower, a spectator taking a seat) starts counting again
from the new seat's numbers; GameShell does this for you.

A page that connects or reconnects is always sent the full state.

Undo is the other thing a secret move must not give away. Declare the step
`simultaneousActionStep({ ..., seatUndo: true })` (#1526) and each seat's undo
takes back its own last action, one at a time, whatever the other seats did
since. A seat's Undo control and its count of actions follow its own actions
alone, and its undo is pushed to it alone, with its `restoreEpoch` risen. A
seat that cannot see what the undo changed is never told of it. One that can
finds the change in its next state with its `othersUndoEpoch` risen, which a
board compares the way it compares `restoreEpoch` to show the change at once
rather than animate it as a move; `useFLIP({ auto: true })` animates every
change it is given, so leave such a frame out of it (#1998).

That holds for an action that changes only the seat's own `Player` (its
attributes and the elements inside it), draws no random number, and writes
log lines and animations to that seat alone (`messageTo`, `animateTo`). An
undo withdraws the log lines the action wrote. Any other action, and a
`.notUndoable()` one, is where that seat's undo stops, and the refusal names
it. So keep a secret round's choices on the `Player` and apply them to the
shared board in an `execute()` after the step. An action declared
`.seatUndoable()` may also change the shared board and still be taken back,
until another seat's action changes or picks an element it changed (#1787).

Without `seatUndo`, only the seat that acted last may undo, and its undo
replaces the whole game: seat 2's Undo control goes away once seat 1 acts after
it, and when seat 1 undoes, every seat is told through `restoreEpoch`. Both
tell a seat that another seat moved.

## Snapshot Mode and World Mode

Everything above describes **snapshot mode**: the whole element tree is
resident in memory, `createSnapshot` writes all of it, and a restore rebuilds
all of it. Every published board game runs this way, and nothing in this
section changes that.

**World mode** (engine contract r17) is the other residency model, for a world
too large to hold at once. The platform keeps only the partitions a command
names resident; every other partition is *absent* from the element tree — not
stubbed, not lazily loaded, absent. `atId`, `all()` and `toJSON` therefore cost
O(resident) rather than O(world), with no change to how traversal or actions
behave.

```typescript
// World mode is declared at CONSTRUCTION, never switched on afterwards.
// A world's element id key is its host's: minted once, stored, passed on
// every wake (#482).
const game = new MyWorld({ playerCount: 200, seed, worldMode: true, elementIdKey: storedKey });

// this subtree loads/checkpoints/evicts as a unit; a root must be a direct
// child of the game, and anything else throws (#1188)
game.definePartition(regionId);

// hydrate a partition the platform has in storage, back under the game
const region = game.adoptSubtree(storedRegionJson);

// after a command runs, ask which partitions it dirtied. ONE call, and it
// consumes: it reports what changed AND re-baselines from the same pass, so a
// command cannot pay for the resident set twice.
const dirty = game.takeTouchedPartitions();

// the pre-command copy to roll a refused command back to, out of the baseline
// the previous take already captured -- nothing is serialized to get it
const bytes = game.partitionBaseline(regionId);   // the region's serialized bytes

game.evictSubtree(regionId);     // residency change, not a game move
```

Three things to know before using it:

- **It is a construction option, and there is no switch.** World mode writes
  element references in attributes as `{ __elementId }` instead of a positional
  branch path, because absence shifts every later sibling index. A tree that
  emitted branch refs and then switched would carry both formats, and the branch
  half would resolve against whatever happened to be resident. It cannot be
  turned on afterwards for the reason `GameOptions.randomness` cannot: a
  subclass constructor body runs after `Game`'s and builds the game's furniture,
  which is exactly the half most likely to hold references. World-mode calls
  throw in snapshot mode rather than quietly working.
- **The colour palette cycles rather than capping the seat count.** A table's
  sixteen colours are a legend a person reads side by side; a world of hundreds
  shows no legend, so seats past the end of the palette wrap. Colour is never
  the sole carrier of player identity — every entry also has a `colorLabel` —
  so two players sharing "Red" is a true fact about the world's size. Snapshot
  mode still refuses to overrun its palette, because a table asking for more
  seats than any host will run is a mistake worth failing on.
- **The engine tracks touches, not contents.** It stores no partition names and
  no partition contents — the platform already knows what it hydrated. What the
  platform cannot see is which partitions a *move* dirtied, so that is the one
  half `takeTouchedPartitions()` supplies. Union it with the partitions you
  hydrated to get the checkpoint's dirty set.
- **The dirty-set pass is once per command, and taking it is what re-baselines.**
  Attribute changes have no write chokepoint to instrument, so they are found by
  serializing each resident partition and comparing it against its baseline.
  That is O(resident) and cannot be less, but it must not be a MULTIPLE of it:
  there is deliberately no idempotent "just look" getter, because when there was
  one the platform read it, then called a separate re-baseline that recomputed
  the identical fingerprints, and a command paid for the whole resident world
  twice before its rollback copy paid a third time (ShufflewickPub #316).

**Declaring a world, and what `boardsmith dev` then does.** A project's
`boardsmith.json` declares which BACKEND runs it:

```json
{ "name": "gloamhall", "backend": "world" }
```

There is no `--world` flag. `backend` is required on every project and has no
default, and `"world"` is what makes a game a world, so `boardsmith dev` reads
it and runs the project as a world -- through `createWorld`, the same runner the
hosting platform uses, which constructs the game with `worldMode: true` and the
world's element id key -- rather than as a table. One way to say it rather than
two. What the choice IMPLIES (no undo, no bots, no spectators; always
asynchronous, always joinable in progress) is resolved by `boardsmith build`
into the manifest's `capabilities` object, which is what every reader consults
instead of the backend's name. See [persistent worlds](./persistent-worlds.md)
for the world runner's contract and what a host must persist.

## Game Lifecycle

```
1. Constructor
   - Register elements
   - Create initial state
   - Register actions
   - Set flow

2. setup() - Called after constructor
   - Additional initialization

3. start() - Game begins
   - Flow starts executing
   - Players take actions

4. The game is finished (finish(winners), or isFinished())
   - The flow ends at once, whatever loop it is in
   - getWinners() called
```

## Game Definition Metadata

Games export a `gameDefinition` object that describes the game to the framework. This metadata enables:
- Game registration and identification
- bot configuration
- Quick-start presets

Lobby configuration (game options, player options, color palettes) is defined in `boardsmith.json`, not in the game definition. This ensures a single source of truth that both the dev server and the platform read from.

### Basic Structure

```typescript
// index.ts
export const gameDefinition = {
  gameClass: MyGame,
  gameType: 'my-game',
  displayName: 'My Game',
  minPlayers: 2,
  maxPlayers: 4,
  bot: {
    objectives: getMyGameObjectives,  // Required for a table game of more than one seat: validate refuses one with no bot
  },
  metrics,                            // Optional balance metrics (defineMetrics, see api/sim.md)
  presets: [ /* ... */ ],             // Optional quick-start presets
  scenarios: { /* ... */ },           // Optional named start positions, for testing one card or rule
};
```

### Lobby Options (boardsmith.json)

Game options, player options, and color palettes are defined in `boardsmith.json`.

#### Game Options

Game-level configuration options that appear in the lobby. `boardsmith.json`'s
`gameOptions` list is the one place a game declares them (#701): the dev host,
`boardsmith simulate`, `createTestGame`, `boardsmith build` and the platform all
read it, and a `gameDefinition` that declares `gameOptions` is refused with a
message saying to move them here. Each entry has an `id`, the name the game
reads the option by.

```json
{
  "gameOptions": [
    {
      "id": "boardSize",
      "type": "number",
      "label": "Board Size",
      "description": "Number of hexes per side",
      "min": 5,
      "max": 19,
      "step": 1,
      "default": 11
    },
    {
      "id": "variant",
      "type": "select",
      "label": "Game Variant",
      "choices": [
        { "value": "standard", "label": "Standard" },
        { "value": "speed", "label": "Speed Mode" }
      ],
      "default": "standard"
    },
    {
      "id": "allowUndo",
      "type": "boolean",
      "label": "Allow Undo",
      "default": true
    }
  ]
}
```

Option types: `number` (with min/max/step), `select` (with choices), `boolean`.
A `select` option's choice values and default are strings, the only values the
platform's lobby carries; every BoardSmith command refuses any other (#1816).
Use a `number` option for a count, such as seconds.

Every option needs a `default`. Every host starts a game with every declared
option: the value someone chose, or else the default. The selection a lobby
admits a choice through (`selectGameOptions`) fills it in, and so does
`GameRunner` itself for a new game, from the declarations its host passes as
`declaredGameOptions` (#708): the `start` op passes the ones the game's bundle
carries, and `createTestGame` (so `boardsmith simulate` too) and the bot
benchmark pass the nearest `boardsmith.json` at or above the directory the tests
run in. So a game reads `options.boardSize` and never repeats the default in
code, and no host can start a game missing an option. A test that builds a
`GameRunner` by hand with explicit options and no declarations gets exactly the
options it passed.
A restored game keeps the options it started with, and nothing fills them: an option added later is missing from saves made before it, so a game keeps a fallback for such an option, or the platform migrates those saves.

#### Designer-only options

A balance knob, such as a loot scale, is for the game's designer, not its
players. Declare it in `boardsmith.json` like any option and mark it
`designerOnly: true`:

```json
{
  "gameOptions": [
    { "id": "lootScale", "type": "number", "label": "Loot scale", "min": 0.5, "max": 2, "step": 0.25, "default": 1, "designerOnly": true }
  ]
}
```

- No lobby, preset or platform offers it. `boardsmith build` leaves it out of
  the manifest the platform's lobby reads, `selectGameOptions` refuses a
  player's selection naming it, and a preset that sets it is refused when the
  game loads.
- `boardsmith simulate --game-option lootScale=1.5`, `--compare lootScale=1,1.5`
  and the dev host's lobby and Table setup set it. The dev host marks it
  "Designer only".
- Every real game is played at its `default`. The rules bundle `boardsmith build`
  publishes carries every option, so the platform's `start` fills it in, and the
  game reads `options.lootScale` like any other option.

#### Player Options

Per-player settings that appear for each player slot in the lobby. They can be declared here or in your `gameDefinition.playerOptions`; `boardsmith dev` and the published manifest both offer the two sets merged by key. A key declared in both must be declared the same in both, or `boardsmith dev` and `boardsmith build` refuse it, naming the key and both declarations. An id declared twice here is refused. A `color` option is never published: the lobby builds colour from `colorPalette` below, so a code-side `color` option is left out and a `color` entry here is refused. Each option must be one the platform's lobby can show: type `number`, `select`, `boolean` or `exclusive`, with a `default`; a `select` or `exclusive` also needs `choices` as `{ "value", "label" }` pairs. Dev and build refuse any other, by name.

```json
{
  "playerOptions": [
    {
      "id": "role",
      "type": "select",
      "label": "Role",
      "choices": [
        { "value": "attacker", "label": "Attacker" },
        { "value": "defender", "label": "Defender" }
      ],
      "default": "attacker"
    }
  ]
}
```

#### Color Palette

Custom player colors for the color picker, each `{ "id", "hex", "label" }`. If omitted, the engine's 16 named colours (`DEFAULT_COLOR_PALETTE`) are used. `createTestGame`, `createHeadlessSession`, `boardsmith validate`, `boardsmith simulate`, `boardsmith build` and `boardsmith evolve-bot-weights` seat players in it too, as the lobby does. A colour list declared in code (a `color` player option or `gameDefinition.colorPalette`) is never published, so `boardsmith dev` refuses to start unless it matches exactly what the lobby will offer; declare custom colours in `boardsmith.json`'s `colorPalette` instead.

```json
{
  "colorPalette": [
    { "hex": "#e74c3c", "label": "Red" },
    { "hex": "#3498db", "label": "Blue" },
    { "hex": "#27ae60", "label": "Green" }
  ]
}
```

Each entry needs a `hex` color value and a `label` for display. Plain hex strings are also accepted (e.g., `["#e74c3c", "#3498db"]`).

While the palette has a colour for every seat, `boardsmith dev` keeps seats' colours apart: it refuses a colour another seat holds, and a seat with no chosen colour is dealt the first palette colour no seat has. Past the palette's end, seats share colours. A colour picked when joining a game in progress applies from the next game, as seat player options do.

### Exclusive Player Options

For asymmetric games where exactly one player must have a specific role (e.g., 1 Sheriff vs many Outlaws), use the `exclusive` type in `playerOptions`:

```json
{
  "playerOptions": [
    {
      "id": "isSheriff",
      "type": "exclusive",
      "label": "Sheriff",
      "description": "Select which player is the sheriff",
      "default": "last",
      "choices": [{ "value": "sheriff", "label": "Sheriff" }]
    }
  ]
}
```

The platform needs `choices` and a string `default`. The default names the seat that holds the option when the table opens: `"last"` is the last seat, a seat number is that seat, and anything else is the first seat; the host can then give it to another seat. At start, the holder's `playerOptions[id]` is the first choice's value (here `"sheriff"`), no other seat has the key, and the game options carry `exclusiveSeats`, mapping each exclusive option's id to its holder's seat. `boardsmith dev` starts a table the same way, and its Table setup sets each seat's player options and which seat holds each exclusive option, refusing a value the platform's lobby would refuse. The `ExclusivePlayerOption` and `StandardPlayerOption` types require the same shape in code, and `NumberPlayerOption` and `BooleanPlayerOption` type the `number` and `boolean` options.

### Presets

Quick-start configurations for common game setups. `boardsmith dev` offers them: `--preset "<name>"` starts the run with one, and the preset picker in Table setup applies one to the next game.

```typescript
presets: [
  {
    name: 'Quick Game',
    description: '7x7 board',
    options: { boardSize: 7 },
  },
  {
    name: 'Play as Sheriff',
    players: [
      { color: '#95a5a6', playerOptions: { role: 'sheriff' } },
      { color: '#e74c3c', isBot: true, botLevel: 'medium' },
    ],
  },
]
```

`options` sets game options, as a player could choose them. `players`, when given, sets up one seat per entry, in seat order, and its length is the player count. Each seat (`PresetSeat`) may set:

- `color`: a colour from `colorPalette`, each seat its own. A seat without one is dealt the first palette colour no other seat has.
- `isBot`: `true` leaves the seat to a bot. `boardsmith dev` seats no one there, and a person already sitting there when the preset is applied moves to a free seat the preset leaves to people, if there is one.
- `botLevel`: the bot's level (`easy`, `medium`, `hard` or an iteration count), on a bot seat only. A bot seat without one plays at `--bot-level`.
- `playerOptions`: the seat's player options by id. An option a seat leaves out takes its default. An exclusive option is set on the one seat that holds it, to its choice (`role: 'sheriff'` above); when no seat sets it, the seat its default names holds it, as at the platform's lobby.

`boardsmith dev` refuses, when the game loads, a preset the platform's lobby would refuse: a game option no player can choose, a seat field other than these four, a colour outside the palette, a bot level that is not one, a `botLevel` on a seat that is not a bot, or player options Table setup would refuse (such as an exclusive option given to two seats). `--game-option`, `--bot` and `--bot-level` beat what the preset sets, and `--players` may only repeat its number of seats.

To test that a preset seats players where its name says, start a test game from it: `createTestGame(MyGame, presetStartOptions(gameDefinition, 'Play as Sheriff'))` (`boardsmith/testing`) starts it with the seats `boardsmith dev --preset` gives it.

### Scenarios

A scenario opens a game already set up to test one card or rule, so nobody has to play until the card turns up by chance. `scenarios` maps a name to a function that builds the position on the board the game's constructor dealt, before the flow opens, so the flow opens on it: a flow that picks its first player from game state (`eachPlayer`'s `startingPlayer`, or an `actionStep` whose `player` reads it) opens on the turn the scenario sets.

```typescript
scenarios: {
  'Surgeon heals in a fight': (game) => {
    const merc = game as MercGame;
    merc.rebelSurgeon().equip(merc.gearNamed('Combat Stims'));
    merc.squadMate().wound(2);
    merc.placeEnemyIn(merc.sectorOf(merc.rebelSurgeon()));
    merc.openingSeat = merc.rebel().seat;
  },
},
```

`boardsmith dev`'s lobby lists the scenarios beside the presets: pick one and Apply, and every new game starts from it until the lobby picks Normal start again. Table setup shows which. The list follows a rules edit, and a scenario the edit removes is dropped. A table started with `--seed <file>` or `--tutorial` offers none, since both already place the board, and a game started from a scenario is not rebuilt by replaying its moves when an edit no longer fits its saved position. A test starts from the same scenario with `createTestGame(MercGame, { playerCount: 2, scenario: { definition: gameDefinition, name: 'Surgeon heals in a fight' } })`, so the hand check and the test open on the same board. Both refuse a name the game does not declare, naming the ones it does.

### Receiving Options in Game Constructor

Your game constructor receives its options as one object: each game option at the top level under its `id`, and `playerConfigs`, one `PlayerConfig` per seat holding that seat's name, bot settings and player options:

```typescript
class MyGame extends Game<MyGame, MyPlayer> {
  constructor(options: MyGameOptions) {
    super(options);

    // Access game options: every option boardsmith.json declares is there,
    // at its default when nobody chose it
    const boardSize = options.boardSize;

    // Access player configs (players are 1-indexed)
    for (const player of this.players) {
      const config = options.playerConfigs?.[player.seat - 1];  // configs array is 0-indexed
      if (config?.color) {
        player.color = config.color;
      }
    }
  }
}
```

## Example: Hex Game

A minimal but complete example from Hex:

```typescript
// game.ts
export class HexGame extends Game<HexGame, HexPlayer> {
  board!: Board;
  winner?: HexPlayer;

  constructor(options: HexOptions) {
    super(options);

    this.registerElements([Board, Cell, Stone]);

    // Create hex board
    this.board = this.create(Board, 'board', { boardSize: 7 });
    for (let r = 0; r < 7; r++) {
      for (let q = 0; q < 7; q++) {
        this.board.create(Cell, `cell-${q}-${r}`, { q, r });
      }
    }

    this.registerAction(createPlaceStoneAction(this));
    this.setFlow(createHexFlow(this));
  }

  override isFinished(): boolean {
    return !!this.winner;
  }

  override getWinners(): HexPlayer[] {
    return this.winner ? [this.winner] : [];
  }
}
```

## Related Documentation

- [Actions & Flow](./actions-and-flow.md) - Deep dive on actions and game flow
- [UI Components](./ui-components.md) - Building game UIs
- [Game Examples](./game-examples.md) - Real game implementations
- [Nomenclature](./nomenclature.md) - Standard terminology reference
