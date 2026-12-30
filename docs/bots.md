# Bots

A bot lets a seat be played by the computer. You do not write the bot's play. You write two small
functions, and BoardSmith searches the game's own moves with them:

- `fill` turns what the bot's seat can see into a whole game state, guessing what it cannot see.
- `score` says how good a position is for a seat, from 0 (lost) to 1 (won).

The search tries the seat's moves, plays random moves for every seat after each one, and scores
where it ends up. Moves that score well for the bot's seat are tried more often, and the one tried most is the one it
makes. Because the search only ever plays the moves your rules offer, a bot never makes an illegal move, and a rule
change needs no bot change.

<!-- motion: how-a-bot-thinks -->
> **How a bot thinks.** A bot plays seat 2 in a game where a card higher than the last one played scores a point. It sees only what its seat sees: its own four of hearts, eight of clubs and queen of diamonds, the backs of seat 1’s three cards, and the six of spades played last. The hidden cards are guessed. From each of its three moves a game is played forward at random, and a score says how well it went. Hundreds more games are tried, with new guesses each time, and the moves that score well are tried more often. The eight has been tried most, so the bot plays the eight. This is a search through the game’s own moves, not an AI model.

This page assumes you have a game from [Getting started](./getting-started.md) and know how moves
are written ([Rules](./rules.md)).

## Give a game a bot

Add `bot` to `rules.game`. Here is a whole game with one: each seat is dealt five cards, and seats
take turns playing a card. A card higher than the last one played scores a point. Hands are hidden,
so the bot has to guess what the other seat holds.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, handOf, nextSeat, perSeat, rulesFor, standardCard, standardDeck, value, zone } from '@boardsmith/engine/stepped';

const HAND = 5;

const schema = defineSchema({
  deck: zone(standardCard, { see: 'nobody' }),
  hands: perSeat(zone(standardCard), { see: 'owner' }),
  top: value<number | null>(),
  points: perSeat(value<number>()),
  turn: value<number>(),
  played: value<number>(),
});

const rules = rulesFor(schema);

const play = rules
  .move({ label: 'Play a card', who: (state) => state.turn })
  .choose('card', ({ state, seat }) => Object.keys(handOf(state.hands, seat)), 'Select a card to play')
  .apply(({ draft, seat, picks, log, end }) => {
    const hand = handOf(draft.hands, seat);
    const { rank } = hand[picks.card]!;
    if (draft.top === null || rank > draft.top) draft.points[seat]! += 1;
    log(`Seat ${seat} played a ${rank}.`);
    delete hand[picks.card];
    draft.top = rank;
    draft.played += 1;
    draft.turn = nextSeat(seat, 2);
    if (draft.played < HAND * 2) return;
    const most = Math.max(...Object.values(draft.points));
    const winners = [1, 2].filter((one) => draft.points[one] === most);
    end(winners.length === 1 ? { winners, scores: draft.points } : { draw: true, scores: draft.points });
  });

export const game = rules.game({
  name: 'Climb',
  players: { min: 2, max: 2 },
  setup: ({ random, newId, perSeat }) => {
    const deck = standardDeck(newId);
    const ids = random.shuffle(Object.keys(deck));
    const dealt = (from: number) => Object.fromEntries(ids.slice(from, from + HAND).map((id) => [id, deck[id]!]));
    return {
      deck: Object.fromEntries(ids.slice(HAND * 2).map((id) => [id, deck[id]!])),
      hands: perSeat((seat) => dealt((seat - 1) * HAND)),
      top: null,
      points: perSeat(() => 0),
      turn: 1,
      played: 0,
    };
  },
  moves: { play },
  bot: {
    // The seat sees its own hand and how many cards are elsewhere. Every other card is dealt at random into those places.
    fill: (view, { seat, random, newId }) => {
      const mine = Object.values(view.hands.mine);
      const unseen = random.shuffle(Object.values(standardDeck(newId)).filter((card) => !mine.some((held) => held.rank === card.rank && held.suit === card.suit)));
      const deal = (count: number) => Object.fromEntries(unseen.splice(0, count).map((card) => [newId(), card]));
      const others = Object.entries(view.hands.others).map(([other, hidden]) => [other, deal(hidden.count)]);
      return { ...view, deck: deal(view.deck.count), hands: { ...Object.fromEntries(others), [seat]: view.hands.mine } };
    },
    // The other seat's cards get new ids on every pass, so the search knows a play by the card's rank.
    moveKey: (state, seat, { picks }) => String(handOf(state.hands, seat)[picks.card]!.rank),
    score: (state, seat) => {
      const lead = state.points[seat]! - state.points[nextSeat(seat, 2)]!;
      if (state.played === HAND * 2) return lead > 0 ? 1 : lead < 0 ? 0 : 0.5;
      return 0.5 + lead / (HAND * 4);
    },
  },
});
```

That is all a game needs. `boardsmith build` then writes `"bot": true` into the manifest, which tells
the platform it may offer bot seats for this game.

## fill

`fill(view, tools)` is handed the bot seat's view, exactly what that seat's player is sent, and
returns a whole state for the rules to search on. `tools` holds `seat`, `seats`, `random` and
`newId`.

- Keep everything in the view as it is, and guess only what the seat cannot see. BoardSmith checks
  this: if the seat would see the filled state differently, the search throws
  "...'s bot filled in seat N's view as a state the seat would see differently."
- A hidden zone arrives as `{ hidden: true, count }`, and another seat's part of a
  `perSeat(..., { see: 'owner' })` field arrives in `others`. Put that many plausible pieces there,
  with ids from `newId`. Those ids differ on every pass, so a move that names one, such as playing
  a card from the other seat's hand, is a new move to the search each time and it never looks past
  it. Give the bot a `moveKey` (see [Revisit moves that name hidden pieces](#revisit-moves-that-name-hidden-pieces)).
- Fill is called again for every pass of the search, with fresh random numbers, so the bot plays
  against many guesses rather than one. Make guesses that could be true: cards already seen should
  not be dealt again.
- Use the `random` and `newId` you are handed, not `Math.random`, so the same request always gives
  the same move.
- When nothing is hidden, the view is already the state: `fill: (view) => view`.

The bot never sees the real state. `fill` is handed the view, not the state, so it cannot cheat by
accident.

## score

`score(state, seat)` returns a number from 0 to 1: 1 when the seat has won, 0 when it has lost,
0.5 for a draw or an even position. A number outside that range throws.

It is read at two kinds of position: where the game has ended, and where a playout stops before
the end (see levels below). At an end, return the result, worked out from the state: `score` is not
told what the rules gave `end`. Before it, return your best estimate of
how the seat stands; the closer the estimate, the stronger the bot. A plain material count or a
points lead is usually enough to start with.

Score every seat fairly: the search asks for each seat's score and lets the other seats play for
themselves with it.

## Levels

The platform asks for a move at one of three levels:

| Level | Search passes | Playout length (moves) |
|---|---|---|
| `easy` | 150 | 6 |
| `medium` | 500 | 10 |
| `hard` | 1500 | 16 |

Passes and playout moves count only real decisions. A move that is the only one the rules offer any seat, such as an End Turn after each move, is played without counting toward the playout's
length, and does not end a pass. Forced moves after a playout's last counted move are played before it
is scored, since a game may settle its result in one. After 100 forced moves in a row the position is
scored where it stands.

A playout that has not reached the end of the game by its length is scored where it stops, which is
why `score` must handle positions before the end. When the seat has exactly one move, the bot makes
it without searching.

A game whose search is too slow at a level, a large game with many seats for one, sets that level's
work in its bot's `levels`: the passes (`iterations`) and the playout length (`depth`), each a whole
number of at least 1. A level it leaves out keeps the numbers above. Keep the passes several times the moves a
seat has to choose from, or each is barely tried. Of moves tried equally often, the bot makes the one that scored best.

```ts
bot: {
  fill: (view) => view,
  score: (state, seat) => scoreOf(state, seat),
  levels: { medium: { iterations: 200, depth: 6 }, hard: { iterations: 600, depth: 10 } },
},
```

The limit is a count of work, not a time, so the same view, seed and level give the same move on
every machine. Rules that set a level BoardSmith does not have, or a count that is not a whole number
of at least 1, are refused when the game is defined.

## What the search considers

The bot tries every move the rules offer except `optional` ones (see
[Move options](./rules.md#move-options)), for its own seat and the others alike, unless a seat can
make no other move: one a seat can repeat, such as rearranging squads beside End turn, could win
the search every time and keep the bot moving. So the search neither makes an optional move while
another is open nor foresees an opponent's. List an optional move in `candidates` for the bot to
make it and foresee it, and leave out repeats that change nothing.

The bot tries what each pick offers:

- `choose`: every option.
- `chooseMany`: up to 30 of the allowed combinations, spread evenly across the sizes and options it allows.
- `number`: up to 30 values, counting up from `min`. A range wider than 30 is only searched at its
  low end.
- `text`: one string of `minLength` copies of `x`. A bot cannot write meaningful text.

A move's `when` and `check` rules apply as usual, so the bot only makes moves a player could make.
A pick with more options than this, or more than the search has passes to try, needs `candidates`.

## Point the search at the moves worth trying

`candidates(state, seat)` is optional. It lists the moves worth searching for a seat, pruned to the
promising ones and most promising first, each with every pick its move takes. Here a seat keeps 7
of its 10 cards, 120 hands of which the search would otherwise try only 30:

```ts
bot: {
  fill: (view) => view,
  score: (state, seat) => scoreOf(state, seat),
  // hands(cards, 7) lists every 7 of the cards; worth(hand) is what a hand scores.
  candidates: (state, seat) =>
    hands(state.cards[seat]!, 7)
      .sort((a, b) => worth(b) - worth(a))
      .slice(0, 20)
      .map((cards) => ({ move: 'keep' as const, picks: { cards } })),
},
```

- With `candidates`, the search tries only the moves listed, for every seat: at the bot's turn,
  deeper in the search and in playouts. It is asked for each seat offered a move, so list moves for
  the other seats too. An empty list says the seat has no move to make: return one only when the
  rules would refuse every pick, or when the seat has only optional moves open and none is worth
  making.
- The search tries the moves in the order listed, so the first are searched even when there are
  more than it has passes. Each pass tries one move it has not tried yet, so a list longer than the
  passes (150 at `easy`, unless `levels` sets them) is searched only at its head, each move once. Keep it short enough for the
  search to compare the moves, a few dozen at most.
- A playout draws a seat at random, then one of the moves listed for it.
- A listed pick is not held to the 30 above. The search checks each move it plays against the
  move's rules, as it would a player's, so the bot still never makes an illegal move; one the rules
  refuse throws "...'s bot listed a move seat N cannot make: ..." with the rules' reason.
- Write the move's name `as const`, as above, so TypeScript checks it and its picks.
- When the bot's seat has one move listed, the bot makes it without searching.

## Revisit moves that name hidden pieces

`moveKey(state, seat, move)` is optional. The search learns which moves are good by trying the same
move again on later passes and looking further past it each time. It knows a move by its name and
picks, so a move naming a piece `fill` made up has new picks on every pass, and the search never
reaches past it: in a game of hidden hands, its lookahead is random play. `moveKey` returns what
makes such a move the same move on every pass, such as the card's rank:

```ts
bot: {
  fill,
  score,
  moveKey: (state, seat, { picks }) => String(handOf(state.hands, seat)[picks.card]!.rank),
},
```

- It is asked for every seat's moves below the bot's own first one, in the state before the move.
  The bot's own first move is always known by its picks, since it is the move the bot makes.
- The search adds the seat and the move's name to the key, so return only what tells apart the
  moves of one name.
- Moves with the same key are one move to the search, which plays the first of them this pass
  lists. Key by what matters to the game: two cards of one rank may be one move, two suits may not
  if a flush can score.
- Return a string. Anything else throws "...'s bot moveKey returned ...", and a `moveKey` that
  throws is reported with the seat and move it was asked about.

## How the platform runs it

Each request is the bot seat's view, the number of seats, the seat, a seed and a level. The bot
answers with a move and its picks, which the platform submits for that seat like any other move.
The same view, seed and level always give the same move. The bot runs in the browser from the same
`rules.js` a build ships, so it costs no server time. The platform asks the bot only for a seat with an open
move that is not `optional`.

## Testing a bot

`boardsmith test` does not run the bot by itself. Its checks play random moves, so a broken `fill`
or `score` only shows when something asks the bot for a move. Write a test that does: ask the bot
for each move of a whole game and play it.

<!-- typecheck: game tests/bot.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { searchMove, viewOf } from '@boardsmith/engine/stepped';
import { table } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

describe('the bot', () => {
  it('plays a whole game against itself', () => {
    const played = table(game, { seats: 2, seed: 'bots' });
    for (let ply = 0; played.data.played < 10; ply += 1) {
      const seat = played.data.turn;
      const answer = searchMove(game, { view: viewOf(game.schema, played.state, seat), seats: 2, seat, seed: `ply ${ply}`, level: 'easy' });
      if (!answer.ok) throw new Error(answer.reason);
      played.play(seat, 'play', { card: answer.picks.card as string });
    }
    expect(played.offers(1).moves).toEqual([]);
  });
});
```

`viewOf(game.schema, state, seat)` builds the view exactly as the platform does, so the test hands
the bot what it gets in play. `searchMove` answers `{ ok: false, reason }` when the seat has no move,
or when the game has no bot.

To check that the bot plays well, set up a position with `table(game, { seats, data })` where one
move is clearly best, and expect the bot to find it at `easy`.

## Playing against the bot

`boardsmith dev --bot 2` seats the bot in seat 2 (`--bot 2,3` seats it in both; leave at least one
seat for yourself). Whenever a bot
seat has a move to make that is not `optional` (see [Move options](./rules.md#move-options)), dev asks the bot at `medium` and plays its answer, which shows in the move
list like any other move. Dev's tab follows whose turn it is among the seats no bot plays, so `--bot 1` opens it on seat 2. A bot does not move while the table
stands back in the move list; make a move there, or go back to the last move. After 50 bot moves
in a row with no other step between, dev stops the bots and says so, until you move. `--bot` is refused
for a game with no `bot`, for a world and with `--tutorial`, where a lesson's own `bot` plays the
other seats (see [Tutorials](./tutorials.md)).

To play against the bot without starting dev again, choose a seat by name in the seat menu, or
switch "Follow whose turn it is" off there. The tab plays that seat, and the bot takes every seat no tab has open, in the game being
played, with its moves and seed kept; it moves at once if one of those seats has a move due, and the
bar says which seats it took. A seat with a tab open stays that tab's, and a tab opened on a bot's
seat takes it back. A tab that still follows whose turn it is plays every seat, so the bot takes
none while one is open, and a seat whose tab just closed is left for two seconds, as a reloaded tab
comes back to it. The address keeps `?seat=1&against=bots`, so a reload, or a reload of the
rules, keeps the bot playing. Switching Follow on again gives those seats back, and a move the bot
was still choosing is dropped; `--bot` seats stay the bot's. Choosing another seat in the menu
swaps sides in the same game: the tab takes that seat and the bot takes the one it left. A tab on a
`--bot` seat only looks at it, so the bot takes no other seat for it.

For two people, open the tabs directly at `?seat=1` and `?seat=2`. An address with only `?seat=N`
never asks for a bot, while choosing a seat by name does, so the bot may move for seat 2 before
its tab opens if you choose seat 1 in the menu first. In a game with no bot, choosing a seat only
keeps the tab there.

A game with a bot can also be played by one player alone: the build writes a `solo.html` in which the
bot takes every seat but the first (see [Playing solo](./ui.md#playing-solo)).

## Not supported yet

- A persistent world cannot have a bot.
- There are three levels, and no limit on search time; a game bounds the work at each with `levels`.
- There is no tool to measure how strong a bot is or to compare two bots.
