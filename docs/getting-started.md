# Getting started

This page takes you from nothing to a published card game: start a project,
write the rules of Crazy Eights for two to four seats, test them, play them in
the browser, give them a board, and publish.

## The path from an idea to players

One command, `boardsmith init`, makes a game you can play: a project with the
whole game in one rules file. `npm install` in it pulls in the engine.
`npx boardsmith dev` hosts real multiplayer on your own machine with no server,
database or service to provision, `npx boardsmith test` drives the same rules
headlessly and checks them for leaked hidden information, and when the game is
ready, `npx boardsmith publish` sends the bundle to ShufflewickPub, where a single
account supplies the networking, the hosting and the social platform around it.
A persistent world is written the same way, with `worldRulesFor` and `rules.world`
in place of `rulesFor` and `rules.game`, and `npx boardsmith dev` runs it on your
laptop with no network at all.
See [Persistent worlds](./persistent-worlds.md) for what a world is and how one is
written.

## Prerequisites

- Node.js 22.22.2 or later in the 22 line, 24.15 or later in the 24 line, or 26 or later. Nodes 23 and 25 are not supported.
- npm.
- git. `boardsmith init` makes each game a git repository, and `boardsmith verify`
  and `boardsmith publish` work on its commits.

## Portrait, One Thumb: The Phone Quality Bar

Most players try a new game on a phone first. Design the board **portrait, one
thumb** at 390×844 from the first day, rather than building a desktop layout
and shrinking it:

- **No sideways scrolling:** the board and the Action Panel fit the width of a
  390×844 portrait screen.
- **Thumb-sized controls:** size every tap target to at least `--bsg-tap-min`
  (44px by default, never below 24px) and keep the moves within thumb reach.
- **Tap-to-zoom readability:** a player reads a card or any text-heavy piece
  with one tap, never by pinching or scrolling sideways.
- **The five-person gate:** before launch, hand a real phone running the game
  to 5 unfamiliar players, say nothing, and fix every place where 2 or more
  hesitate or give up.

[Playing on a Phone](./ui.md#playing-on-a-phone) has the patterns and the checks.

## Make the project

```bash
npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init crazy-eights
cd crazy-eights
npm install
```

The first command fetches BoardSmith from boardsmith.dev, where its releases are, and makes
the project. The project keeps the version that made it: `package.json` names that exact
version, and `.npmrc` says where to get it. Once `npm install` has put it there, every command
in the project's folder starts with `npx boardsmith`, which runs that version.

`init` makes a table game. Add `--world` for a [persistent world](./persistent-worlds.md) or
`--realtime` for a [real-time game](./realtime-games.md). `--rulebook <path>` archives a
rulebook into the project for the `bs-` skills.

`init` writes these files, commits them as the first commit, and makes the empty
`public/` and `design/` folders:

```
crazy-eights/
  boardsmith.json     the game's listing: name, description, audience, tags, play time
  package.json        the version of BoardSmith, and vue, vite, vitest, vue-tsc
  .npmrc              where to get BoardSmith
  tsconfig.json       extends @boardsmith/engine/tsconfig.json, the options every game shares
  vite.config.ts
  .gitignore          includes .boardsmith/, where commands keep their working files
  AGENTS.md           for coding agents: the commands, the API on one page, and your hard rules
  CLAUDE.md           @AGENTS.md, so Claude Code reads the same file
  src/rules/index.ts  the whole game: a small take-the-last-stone game to start from
  tests/game.test.ts  its tests
  public/             files served with the page, named by a relative path: public/x.png is x.png
  design/             notes for the bs- skills
```

There is no `index.html`, `main.ts` or `App.vue`. BoardSmith builds the page
around your rules, so the game is playable before you write any interface. It
also installs a git `pre-commit` hook used by the `bs-` skills.

Replace the scaffold's rules and test with the game below. The rest of this page
builds it a step at a time; the complete files are at the end of each step.

## Write the rules

Crazy Eights: each seat is dealt five cards and one card is turned up to start
the pile. On your turn, lay a card that matches the suit to follow or the rank
of the top card. An eight can always be laid, and you name the suit the next
seat must follow. If you cannot lay a card, draw one and your turn ends. The
first seat to lay its last card wins.

### The schema

Everything the game remembers is declared once, in the schema. Each field also
says who sees it, and the host builds each seat's view from these declarations
alone:

```ts
const schema = defineSchema({
  stock: zone(standardCard, { see: 'nobody', kind: 'deck' }),
  hands: perSeat(zone(standardCard, { kind: 'hand' }), { see: 'owner' }),
  discard: zone(standardCard, { kind: 'pile', top: 'top' }),
  top: value<string>(),
  suit: value<string>(),
  turn: value<number>(),
});
```

- `zone(standardCard)` is a keyed collection of cards, `{ [id]: { rank, suit } }`.
  `standardCard` comes from the kit, which names each card in words: "Queen of
  hearts". A piece of your own takes a name from its fields:
  `piece({ size: value<number>() }, { name: ({ size }) => `Ship ${size}` })`.
- `kind` says what a zone is on the table: a `hand`, a `deck`, a `pile` with the
  field that holds its top card's id, or a `grid` with its board. BoardSmith
  draws the table from the kinds, so the game needs no board of its own.
- `stock` is seen by nobody: every seat sees only `{ hidden: true, count }`.
- `hands` holds one zone per seat. With `see: 'owner'` a seat sees its own as
  `hands.mine` and the others as `hands.others`, each a count.
- `discard`, `top`, `suit` and `turn` are seen by everyone.
- State is plain JSON. A field that may be empty is `| null`, never optional.

### Setup with a shuffled deck

`setup` returns the whole starting state. Its tools give the seat count, ids,
and the seeded random source:

```ts
setup: (tools) => {
  const stock = standardDeck(tools.newId);
  const hands = tools.perSeat((): Record<string, StandardCard> => ({}));
  const order = tools.random.shuffle(Object.keys(stock));
  order.slice(0, tools.seats * HAND_SIZE).forEach((id, i) => movePiece(stock, handOf(hands, (i % tools.seats) + 1), id));
  const top = order[tools.seats * HAND_SIZE]!;
  const discard: Record<string, StandardCard> = {};
  const { suit } = movePiece(stock, discard, top);
  return { stock, hands, discard, top, suit: suitNames[suit], turn: 1 };
},
```

`standardDeck(newId)` makes the 52 cards, `movePiece(from, to, id)` moves one
card between zones under the same id, and `handOf(hands, seat)` is one seat's
hand. Use `tools.random` for every random choice: `Math.random`, `Date.now` and
timers throw inside rules while you develop and test, because the same seed
must always give the same game.

### Moves and picks

A move says who may make it (`who`), when it is available (`when`, which
returns `true` or the reason behind the "?" beside the greyed move), what the seat picks,
and what it does (`apply`):

```ts
const playEight = rules
  .move({ label: 'Play an eight', who: toPlay, when: ({ state, seat }) => (playable(state, seat, true).length > 0 ? true : 'You hold no eight') })
  .choose('card', ({ state, seat }) => playable(state, seat, true), { prompt: 'Choose an eight', zone: 'hands' })
  .choose('suit', () => SUITS, 'Name the suit the next seat must follow')
  .apply(({ draft, seat, picks, log }) => {
    const card = lay(draft, seat, picks.card, picks.suit);
    log(`Seat ${seat} played ${cardName(card)} and named ${picks.suit}.`);
  });
```

- `who` returns the seat (or seats) offered the move, or `[]` for nobody.
  `toPlay` offers every move to the seat whose turn it is.
- Each `choose` is a pick. Its options are worked out from the state and the
  picks before it, and the engine refuses anything that is not one of them, so
  `apply` never sees an illegal card. The pick kinds are `choose`, `chooseMany`,
  `number` and `text`; a card is picked by its id.
- `zone: 'hands'` says where the pick's ids are. The table then highlights those
  cards, and the Action Panel calls them by name.
- `apply` writes to a draft of the state. Nothing changes until the move is
  accepted.
- Keep each pick's options non-empty whenever the move is available: say why in
  `when` instead. A pick with nothing to choose is a rules error.

`playCard` is the same with one pick, and `draw` has no picks at all. Because an
eight is only ever offered by `playEight`, clicking an eight on the board starts
that move, and clicking any other card starts `playCard`.

### The after hook and the end of the game

`after` runs after setup and after every accepted move, for the steps nobody
chooses. Here it ends the game for the winner and refills the stock:

```ts
after: (draft, { log, end }) => {
  for (let seat = 1; seat <= seatsAt(draft); seat += 1) {
    if (Object.keys(handOf(draft.hands, seat)).length > 0) continue;
    log(`Seat ${seat} played their last card and wins.`);
    end({ winners: [seat] });
    return;
  }
  if (Object.keys(draft.stock).length > 0 || Object.keys(draft.discard).length === 1) return;
  for (const id of Object.keys(draft.discard)) if (id !== draft.top) movePiece(draft.discard, draft.stock, id);
  log('The pile under the top card becomes the new stock.');
},
```

A game ends only when its rules call `end`, which says who won. After it no seat
is offered a move, and the page says "The game is over." and names the winners.
`end` also takes a draw, a loss for everyone and each seat's score. A game that
leaves every seat without a move and never calls `end` is stuck, and throws (see
[How a game ends](./rules.md#how-a-game-ends)).

### The message log

`log(text)` adds a line to the message log that the page shows beside the
players, newest line first. `log(text, { to: [seat] })` addresses a line to some
seats only, which is how a seat learns the card it drew while the others learn
only that it drew:

```ts
log(`You drew ${cardName(card)}.`, { to: [seat] });
log(`Seat ${seat} drew a card.`);
```

The log is not part of the state. `boardsmith test` fails a game whose log tells
a seat something that depends on cards it cannot see.

### The whole rules file

<!-- typecheck: game src/rules/index.ts -->
```ts
import { cardName, defineSchema, handOf, movePiece, nextSeat, perSeat, rulesFor, standardCard, standardDeck, suitNames, value, zone, type DeepReadonly, type Draft, type StandardCard, type StateOf } from '@boardsmith/engine/stepped';

const HAND_SIZE = 5;
export const SUITS = Object.values(suitNames);

const schema = defineSchema({
  stock: zone(standardCard, { see: 'nobody', kind: 'deck' }),
  hands: perSeat(zone(standardCard, { kind: 'hand' }), { see: 'owner' }),
  discard: zone(standardCard, { kind: 'pile', top: 'top' }),
  top: value<string>(),
  suit: value<string>(),
  turn: value<number>(),
});
type State = DeepReadonly<StateOf<typeof schema>>;
type Table = Draft<StateOf<typeof schema>>;

const seatsAt = (state: State | Table): number => Object.keys(state.hands).length;

// The cards a seat may lay now: its eights, or the cards that match the suit to follow or the top card's rank.
function playable(state: State, seat: number, eights: boolean): string[] {
  const top = state.discard[state.top]!;
  return Object.entries(handOf(state.hands, seat))
    .filter(([, card]) => (card.rank === 8 ? eights : !eights && (suitNames[card.suit] === state.suit || card.rank === top.rank)))
    .map(([id]) => id);
}

// Lay a card from the seat's hand on the pile, set the suit to follow, and pass the turn.
function lay(draft: Table, seat: number, id: string, suit: string | null): StandardCard {
  const card = movePiece(handOf(draft.hands, seat), draft.discard, id);
  draft.top = id;
  draft.suit = suit ?? suitNames[card.suit];
  draft.turn = nextSeat(seat, seatsAt(draft));
  return card;
}

const rules = rulesFor(schema);
const toPlay = (state: State) => state.turn;

const playCard = rules
  .move({ label: 'Play a card', who: toPlay, when: ({ state, seat }) => (playable(state, seat, false).length > 0 ? true : 'No card in your hand matches the pile') })
  .choose('card', ({ state, seat }) => playable(state, seat, false), { prompt: 'Choose a card that matches the suit or the rank', zone: 'hands' })
  .apply(({ draft, seat, picks, log }) => {
    const card = lay(draft, seat, picks.card, null);
    log(`Seat ${seat} played ${cardName(card)}.`);
  });

const playEight = rules
  .move({ label: 'Play an eight', who: toPlay, when: ({ state, seat }) => (playable(state, seat, true).length > 0 ? true : 'You hold no eight') })
  .choose('card', ({ state, seat }) => playable(state, seat, true), { prompt: 'Choose an eight', zone: 'hands' })
  .choose('suit', () => SUITS, 'Name the suit the next seat must follow')
  .apply(({ draft, seat, picks, log }) => {
    const card = lay(draft, seat, picks.card, picks.suit);
    log(`Seat ${seat} played ${cardName(card)} and named ${picks.suit}.`);
  });

const draw = rules
  .move({
    label: 'Draw a card',
    who: toPlay,
    when: ({ state, seat }) => (playable(state, seat, false).length + playable(state, seat, true).length === 0 ? true : 'You have a card you can play'),
  })
  .apply(({ draft, seat, random, log }) => {
    const ids = Object.keys(draft.stock);
    if (ids.length === 0) {
      log(`Seat ${seat} cannot draw and passes.`);
    } else {
      const card = movePiece(draft.stock, handOf(draft.hands, seat), random.pick(ids));
      log(`You drew ${cardName(card)}.`, { to: [seat] });
      log(`Seat ${seat} drew a card.`);
    }
    draft.turn = nextSeat(seat, seatsAt(draft));
  });

export const game = rules.game({
  name: 'Crazy Eights',
  players: { min: 2, max: 4 },
  setup: (tools) => {
    const stock = standardDeck(tools.newId);
    const hands = tools.perSeat((): Record<string, StandardCard> => ({}));
    const order = tools.random.shuffle(Object.keys(stock));
    order.slice(0, tools.seats * HAND_SIZE).forEach((id, i) => movePiece(stock, handOf(hands, (i % tools.seats) + 1), id));
    const top = order[tools.seats * HAND_SIZE]!;
    const discard: Record<string, StandardCard> = {};
    const { suit } = movePiece(stock, discard, top);
    return { stock, hands, discard, top, suit: suitNames[suit], turn: 1 };
  },
  // After setup and after every move: the seat that emptied its hand wins, and an empty stock is refilled from the pile.
  after: (draft, { log, end }) => {
    for (let seat = 1; seat <= seatsAt(draft); seat += 1) {
      if (Object.keys(handOf(draft.hands, seat)).length > 0) continue;
      log(`Seat ${seat} played their last card and wins.`);
      end({ winners: [seat] });
      return;
    }
    if (Object.keys(draft.stock).length > 0 || Object.keys(draft.discard).length === 1) return;
    for (const id of Object.keys(draft.discard)) if (id !== draft.top) movePiece(draft.discard, draft.stock, id);
    log('The pile under the top card becomes the new stock.');
  },
  moves: { playCard, playEight, draw },
});
```

The rules entry must export the game as `game`, and `boardsmith.json` must say
`"backend": "table"` for a game made with `rules.game`. The name players see is
the rules' `name`, and the seat range is the rules' `players`.
[Rules](./rules.md) covers everything a move and a game can declare, and
[The standard kit](./kit.md) covers the cards, hands and turn order used here.

## Test it

`table(game, { seats, ... })` from `@boardsmith/engine/stepped/testing` plays the game
headlessly. Start it from a seed, as a real table does, or from a position
written out in full with `data`, which skips setup. Move names and picks are
typed from the rules, so a misspelt move or pick is a type error.

- `play(seat, move, picks)` makes a move and throws with the reason if it is
  refused.
- `refusal(seat, move, picks)` returns the reason a move is refused, and throws
  if it is accepted.
- `data` is the whole state; `view(seat)` is what that seat sees; `offers(seat)`
  lists its moves; `result()` is how the game ended.

<!-- typecheck: game tests/game.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { table } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

// Seat 1 holds 9 of hearts and 8 of clubs, seat 2 holds king of spades and 2 of diamonds; 4 of hearts is on the pile.
const position = {
  stock: { s1: { rank: 5, suit: 'C' }, s2: { rank: 6, suit: 'D' } },
  hands: {
    1: { a: { rank: 9, suit: 'H' }, b: { rank: 8, suit: 'C' } },
    2: { c: { rank: 13, suit: 'S' }, d: { rank: 2, suit: 'D' } },
  },
  discard: { p: { rank: 4, suit: 'H' } },
  top: 'p',
  suit: 'hearts',
  turn: 1,
} as const;

describe('Crazy Eights', () => {
  it('deals five cards to each seat and turns one card up', () => {
    const played = table(game, { seats: 3, seed: 'deal' });
    for (const seat of [1, 2, 3]) expect(Object.keys(played.data.hands[seat]!)).toHaveLength(5);
    expect(Object.keys(played.data.discard)).toHaveLength(1);
    expect(Object.keys(played.data.stock)).toHaveLength(52 - 15 - 1);
  });

  it('shows a seat its own hand and only the size of the others', () => {
    const view = table(game, { seats: 2, data: position }).view(1).data;
    expect(Object.keys(view.hands.mine)).toEqual(['a', 'b']);
    expect(view.hands.others['2']).toEqual({ hidden: true, count: 2 });
    expect(view.stock).toEqual({ hidden: true, count: 2 });
  });

  it('lays a card that matches the suit and passes the turn', () => {
    const played = table(game, { seats: 2, data: position });
    played.play(1, 'playCard', { card: 'a' });
    expect(played.data.top).toBe('a');
    expect(played.data.turn).toBe(2);
  });

  it('refuses a card that matches neither suit nor rank', () => {
    const played = table(game, { seats: 2, data: { ...position, turn: 2 } });
    expect(played.refusal(2, 'playCard', { card: 'c' })).toMatch(/./);
  });

  it('lets an eight name the suit the next seat must follow', () => {
    const played = table(game, { seats: 2, data: position });
    played.play(1, 'playEight', { card: 'b', suit: 'spades' });
    expect(played.data.suit).toBe('spades');
    played.play(2, 'playCard', { card: 'c' });
    expect(played.data.top).toBe('c');
  });

  it('offers a draw only to a seat with nothing to play', () => {
    const played = table(game, { seats: 2, data: { ...position, turn: 2 } });
    expect(played.refusal(1, 'draw')).toMatch(/not yours/);
    played.play(2, 'draw');
    expect(Object.keys(played.data.hands[2]!)).toHaveLength(3);
    expect(played.data.turn).toBe(1);
  });

  it('ends the game when a seat lays its last card', () => {
    const played = table(game, { seats: 2, data: { ...position, hands: { ...position.hands, 1: { a: { rank: 9, suit: 'H' } } } } });
    played.play(1, 'playCard', { card: 'a' });
    expect(played.result()).toEqual({ winners: [1] });
    expect(played.offers(2).moves).toEqual([]);
  });
});
```

Run the tests with `npx boardsmith test`, never a bare `vitest`:

```bash
npx boardsmith test
```

```
Running game tests...

 ✓ tests/game.test.ts (7 tests) 9ms

 Test Files  1 passed (1)
      Tests  7 passed (7)

  The manifest derives from the rules.
  Random games reached 324 positions with no hidden information leaked; the largest state was 1660 of 8323072 bytes.
  No recorded games in tests/recordings/.

All tests passed!
```

After your tests pass, `boardsmith test` checks the game on its own:

- `boardsmith.json` and the rules agree, so the game's listing can be built.
- It plays random games at the fewest and the most seats (here 2 and 4). At
  every position it changes what each seat cannot see (the stock, the other
  hands) while keeping that seat's view the same, and fails if the seat would
  then be offered different moves or picks, or told different log lines. This
  catches rules that leak hidden information, which types cannot.
- No state grows past the size a host keeps.
- Every game saved from `boardsmith dev` with "Save as test" still plays to the
  same end.

[Testing](./testing.md) covers the test kit and these checks.

## Play it

<!-- motion: edit-while-you-play -->

```bash
npx boardsmith dev
```

`boardsmith dev` serves the game at the address it prints and opens one tab, at
the fewest seats the game takes. `--players 4` seats four, `--no-open` opens no
tab, and `--port <number>` picks the port. The tab follows whose turn it is: it
plays whichever seat the game awaits, never a bot's, so you can play every seat
in it. An address with `?seat=2` stops it on one seat, so two tabs at `?seat=1`
and `?seat=2` play each other, and the seat menu's "Follow whose turn it is"
starts following again. Choosing a seat in the seat menu at the left of the bar,
or switching "Follow whose turn it is" off, keeps the tab on that seat and, for a
game with a bot, seats the bot in every seat no tab has open, at once and in the
game being played; see [Bots](./bots.md#playing-against-the-bot).

The page is the one a player gets on ShufflewickPub. With no board of your own,
BoardSmith draws the table from the zones' kinds: the other players with the
size of each hand, the stock with its count, the pile's top card, and your hand
at the bottom. The cards you may play are ringed. Press one to play it; press an
eight and the table asks for the suit, and Back steps out before the move is
sent. That is enough to play with friends. The Action Panel, which **Actions**
opens, lists the same moves as buttons (a greyed move shows its reason), and the
message log sits beside the players.

The bar above the page:

- **Moves** lists the moves made. Click one to go back to it, or "Before the
  first move". A move made from there replaces the moves after it.
- **New game** starts a new game, with a new deal. Click it twice: the first
  click asks you to confirm.
- **Table setup** shows the players, the bot seats, the seed the game was dealt
  from, its options and each seat's
  [seat options](./rules.md#seat-options), and deals again from a seed, player
  count, options and seat options you choose, one row per seat. Picking a value
  of an exclusive seat option that another seat holds hands that seat yours.
  New game, a save under `src/rules/` and Save as test keep each seat's values.
  The same seed deals the same game. A game that declares
  `scenarios` (see [Rules](./rules.md#scenarios)) also shows the scenario it
  was dealt from and lets you pick one to deal from, or none for the game's own
  setup. New game, a save under `src/rules/`, and Save as test keep the
  scenario (once the state is edited in Debug, Save as test saves from the
  edit instead); when reloaded rules no longer declare it, dev deals from the game's
  own setup and says so. In a campaign, a sitting dealt from a scenario carries
  nothing forward: New game deals the scenario again and leaves the campaign's
  store as it was. A game with a `colorPalette`
  gives each seat a colour from it there, never two the same, as the lobby
  does, and the board shows a change at once.
- **Show state, not board** shows the seat's view as fields in place of the
  table or your board, with the Action Panel open on every move, to check the rules alone or
  tell a board bug from a rules bug. It stays on through a reload and a seat
  change; press it again for the board.
- **Debug** shows the whole state, every hidden field included and marked with
  who sees it, and, for the seats you tick, each seat's view, log and moves
  (with the reason for each greyed one) side by side. In a table game, "Edit
  the state" lets you change the state's JSON at the move the table stands at
  and start the table again from it. The move list starts over from there, the
  edit is kept when the rules reload, and New game deals again from setup, or
  from the scenario the table was dealt from. An
  edit that leaves out a field the schema declares is refused, naming it.
- **Save as test** writes the moves so far to `tests/recordings/<time>.json`.
  `boardsmith test` replays every recording and fails, naming the file, when a
  rules change makes a recorded move refused or ends it somewhere else. Commit
  the recordings you want to keep.

Saving a file under `src/rules/` reloads the rules and replays the moves so
far. The first move that no longer plays, and every move after it, is dropped
with a notice.

The Action Panel shows an **Undo** button while the seat may take back its own
last move, which it may while nothing since depends on it. In Crazy Eights every
move hands the turn on or shows a card, so Undo does not show. [Rules](./rules.md)
says when undo is allowed.

## Add a board

The table BoardSmith draws is enough to play the game. When you want your own
look, add a board, and it takes the drawn table's place. The board is a Vue
component, `src/ui/Board.vue`, and `src/ui/index.ts` gives it to
the page. The board and the Action Panel share one seat, from `useSeat`, so a pick made on either shows on both:

- `seat.view` is the seat's view, typed from the rules (`null` until the first
  one arrives).
- `seat.pick(option)` picks an option. With no move in progress it starts the one
  move whose first pick offers that option.
- `seat.isTarget(option)` says whether picking it now does something, for
  highlighting; `seat.isPicked(option)` says whether it is already picked.
- `seat.start(move)` starts a move by name, and plays it at once when it has no
  picks.
- `seat.making` is the move in progress, with `making.next`, the pick it needs next.

This board shows the stock, the top card, the suit to follow and the other
hands' sizes. Your cards are buttons: a playable card is highlighted, and a tap
lays it. A tap on an eight starts "Play an eight", and the board then offers the
same four suits the Action Panel does. A tap on the stock draws when drawing is
the seat's move.

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { cardName } from '@boardsmith/engine/stepped';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import { SUITS, type game } from '../rules/index.js';

const seat = useSeat<typeof game>();
const data = computed(() => seat.view?.data ?? null);

const hand = computed(() => Object.entries(data.value?.hands.mine ?? {}).sort(([, a], [, b]) => a.suit.localeCompare(b.suit) || a.rank - b.rank));
const top = computed(() => (data.value === null ? null : data.value.discard[data.value.top] ?? null));
const others = computed(() => Object.entries(data.value?.hands.others ?? {}));
const canDraw = computed(() => seat.moves.some((offer) => offer.move === 'draw' && offer.available));
// While an eight is being played, the board offers the suits the Action Panel offers.
const naming = computed(() => SUITS.filter((suit) => seat.making?.next.name === 'suit' && seat.isTarget(suit)));
</script>

<template>
  <section v-if="data" class="crazy" aria-label="Crazy Eights table">
    <p class="crazy__others">
      <span v-for="[other, held] in others" :key="other">Seat {{ other }}: {{ held.count }} cards</span>
    </p>
    <div class="crazy__middle">
      <button type="button" class="crazy__card crazy__card--back" :disabled="!canDraw" @click="seat.start('draw')">
        Stock ({{ data.stock.count }})
      </button>
      <span v-if="top" class="crazy__card">{{ cardName(top) }}</span>
      <span class="crazy__suit">Follow: {{ data.suit }}</span>
    </div>
    <div v-if="naming.length > 0" class="crazy__naming">
      <button v-for="suit in naming" :key="suit" type="button" class="crazy__card" @click="seat.pick(suit)">{{ suit }}</button>
    </div>
    <div class="crazy__hand" aria-label="Your hand">
      <button
        v-for="[id, card] in hand"
        :key="id"
        type="button"
        class="crazy__card"
        :class="{ 'crazy__card--target': seat.isTarget(id), 'crazy__card--picked': seat.isPicked(id) }"
        @click="seat.pick(id)"
      >
        {{ cardName(card) }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.crazy {
  display: flex;
  flex: 1 1 20rem;
  flex-direction: column;
  gap: 1rem;
}

.crazy__others,
.crazy__middle,
.crazy__naming,
.crazy__hand {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  margin: 0;
}

.crazy__card {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--bsg-tap-min);
  min-height: var(--bsg-tap-min);
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--bsg-line);
  border-radius: 0.375rem;
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  font: inherit;
}

.crazy__card--back {
  font-style: italic;
}

.crazy__card--target {
  outline: 3px solid var(--bsg-accent);
}

.crazy__card--picked {
  font-weight: 700;
}
</style>
```

The board only offers what the rules offer: it asks the seat what is a target
and sends picks through it, and the engine checks every pick again. Every move
can still be made from the Action Panel, which **Actions** opens under the
board.

`src/ui/index.ts` gives the page the board, and lists in `handles` the moves it
makes from start to finish, here all three. The page then starts with the Action
Panel closed and the board on the whole screen; the panel opens by itself for any
move the list leaves out:

<!-- typecheck: game src/ui/index.ts -->
```ts
import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';

export default defineUi<typeof game>({ board: Board, handles: ['playCard', 'playEight', 'draw'] });
```

Adding or deleting this file while `boardsmith dev` runs reloads the page with or
without the board.

`boardsmith typecheck` checks the board against the rules' types, so a renamed
field or move fails the type check (and `boardsmith verify`), not a game in
progress.
[The game page](./ui.md) covers the board in full.

## The game's listing: boardsmith.json

`boardsmith.json` holds what the platform lists about the game. Replace the
scaffold's with Crazy Eights':

```json
{
  "name": "crazy-eights",
  "backend": "table",
  "description": "Match the suit or the rank, and play an eight to name a new suit. Empty your hand first to win.",
  "audience": "casual",
  "tags": ["card-game", "shedding"],
  "playtime": { "min": 10, "max": 20 },
  "cooperative": false,
  "complexity": 1
}
```

- Required: `name`, `backend`, `description`, `audience`, `tags`, `playtime`,
  `cooperative`. `complexity` (1 to 5) is optional.
- `name` is the game's slug. The name players see is the rules' `name`.
- `"backend"` is `"table"` for `rules.game` and `"world"` for `rules.world`. A
  mismatch is refused with the fix.
- Do not write `displayName` or `playerCount`: the rules state them (`name`,
  `players`). Build refuses `displayName`, and validate refuses `playerCount`.
- `firstTurnTip` is an optional one-sentence tip for a player's first turn. The
  table page shows it above the board in a player's first game of yours, until
  they dismiss it or make a move, and never to a spectator or in the tutorial.
- `colorPalette` is an optional list of colours a player may choose for their
  seat in a table game's lobby, each `{ "id": "red", "label": "Red", "hex":
  "#b5544e" }`: at least one per seat, each with its own id and hex. The rules never see
  it, so log seats, not colour names. See [Seat colours](./ui.md#seat-colours).
- `thumbnail` is an optional path to a thumbnail image. Add it only once the
  file exists: `boardsmith validate` fails on a declared asset path that names
  no file.

### Cover art

Three optional fields give the platform the game's cover art. Each is a path
relative to the project root. `boardsmith build` copies the file into the
bundle at the same path, and the platform stores it at publish and makes every
smaller size itself, so supply one file per field at full size:

```json
  "backdrop": "art/backdrop.jpg",
  "logo": "art/logo.png",
  "box": "art/box.png"
```

| Field | Size | Format | Max bytes |
|---|---|---|---|
| `backdrop` | exactly 1500 x 500 | JPEG or WebP | 400 KB (409,600 bytes) |
| `logo` | exactly 1500 x 1500 | PNG with transparency | 1 MB (1,048,576 bytes) |
| `box` | exactly 280 x 280 | PNG with transparency | 1 MB (1,048,576 bytes) |

`boardsmith validate` reads each file's format and size from its header, not
its extension, and fails on art outside this table or on a declared file that
does not exist. A path under `ui/`, `rules/` or `dist/`, or outside the
project, is refused, because the build would replace or move it. A game with
no art still builds and publishes, and the platform shows a placeholder.

### Artwork that lives outside the bundle

A published bundle may load images only from its own files and `data:` URIs. A
game whose artwork lives somewhere else shows no pictures unless it declares
where they come from, with `imageSources`:

```json
  "imageSources": ["https://raw.githubusercontent.com/owner/art/abc123/"]
```

Each entry is an `https://` origin, or an origin and a path prefix ending in a
slash. Prefer the prefix: it opens one folder at one commit, not a whole host.
It covers images only. `boardsmith validate` scans the built bundle for remote
image URLs and fails on any that no entry covers, so a picture that shows on
your machine cannot be blocked once the game is published.

## Share it with friends

You can put the game online for friends before it is finished:

```bash
npx boardsmith login
npx boardsmith publish --prod --preview --publisher <slug>
```

`boardsmith login` opens shufflewick.pub in your browser. Sign in or make an
account there, make a publisher if you have none, and press Approve. The command
then saves a key for that one publisher on this computer, says which publisher it
is, and prints the publish command with its slug. Do it once per computer.

`--preview` builds and validates the game as it is now, committed or not, and
prints a link. Anyone with the link can open the game and play it, and nobody
finds it without the link. A preview never replaces the version of a game that is
already public.

On a computer with no browser, such as over SSH, make a key at
<https://shufflewick.pub/account/api-keys> and add `--api-key spk_...` to one
publish, which saves it.

## Verify and publish

```bash
git add src tests boardsmith.json package-lock.json
git commit -m "Crazy Eights"
npx boardsmith verify
```

`boardsmith verify` is the check before a change is done and before a publish.
It needs a clean, committed tree. It runs `boardsmith test`,
`boardsmith typecheck`, `boardsmith build` and `boardsmith validate` side by
side, checks that a test plays each of the game's moves, and records the result
for the commit:

```
  pass  test       7 tests passed in 1 file. The engine's checks of the game passed.
  pass  typecheck  No type errors.
  pass  build      `boardsmith build` passed.
  pass  validate   `boardsmith validate` passed.
  pass  verbs      Every one of the 3 verbs the game defines is dispatched through the engine by a test.
```

`boardsmith build` writes the bundle to `dist/`, just as publish uploads it: the
rules the host runs (`dist/rules.js`), the page (`dist/index.html`, with your
board), the files in `public/`, and `dist/boardsmith.json`, which is derived from
the rules and your own `boardsmith.json`. `boardsmith validate` checks the listing, the types,
asset paths, cover art and the bundle's size.

Then publish. It needs the key [`boardsmith login`](#share-it-with-friends) saved.
Every publish names its platform, and there is no default:

```bash
npx boardsmith publish --dev --publisher <slug>    # a local ShufflewickPub at http://localhost:3006
npx boardsmith publish --prod --publisher <slug>   # shufflewick.pub, where players see it
```

- Publish refuses unless `boardsmith verify` passed for the exact commit on a
  clean tree, and it uploads the bundle verify built.
- `--publisher <slug>` names the publisher that owns the game on the platform.
  It is saved as `publisher` in `boardsmith.json`, so later publishes leave it out.
- Each platform has a key of its own. `boardsmith login --dev` signs in to the
  local one.
- The platform finds the game by publisher and by the slug of `name` in
  `boardsmith.json`, and numbers each version it publishes (1, 2, 3, ...).
  Publish prints the number, the game's address and who can open it. A new game
  is private until you share it, on its page or with `--preview`. `package.json`
  needs no version.
- `--dry-run` shows what would be published without uploading.

## Next steps

- [Rules](./rules.md): schema and state, moves and picks, the after hook, options,
  randomness, the message log, hidden information, undo, reactions, timers and
  platform-run work.
- [The standard kit](./kit.md): cards and decks, hands, moving pieces, turn order,
  square and hex grids.
- [The game page](./ui.md): the Action Panel, `src/ui/index.ts`, `useSeat`, and
  playing on a phone.
- [Testing](./testing.md): the test kit, what `boardsmith test` checks by itself,
  recordings, `boardsmith verify` and `boardsmith validate`.
- [Bots](./bots.md): an opponent that plays from what its seat can see.
- [Tutorials](./tutorials.md): a guided first game, played in the browser.
- [Persistent worlds](./persistent-worlds.md): one shared world with many seats.
- [Real-time games](./realtime-games.md): games that run on a clock, a separate model.
