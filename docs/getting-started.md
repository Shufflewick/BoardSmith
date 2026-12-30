# Getting started

In about ten minutes you will make a card game, change its rules while you play it, and play it online with friends.

You need:

- [Node.js](https://nodejs.org) 22.22.2 or later, 24.15 or later, or 26 or later (not 23 or 25). npm comes with it.
- [git](https://git-scm.com).
- A text editor and a terminal.

## Start a game

```bash
npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init crazy-eights
cd crazy-eights
npm install
npx boardsmith dev
```

If npm asks to install `@boardsmith/engine`, press Enter. The last command opens a small game in your browser: fifteen stones, and whoever takes the last one wins. Take a few. The page always plays the seat whose turn it is, so you can play both sides.

Leave it running. Everything below happens in the `crazy-eights` folder it made.

## Turn it into a card game

A game's rules are one file, `src/rules/index.ts`. Replace everything in it with Crazy Eights, and save:

<!-- typecheck: game src/rules/index.ts -->
```ts
import {
  cardName, defineSchema, handOf, movePiece, nextSeat, perSeat, rulesFor,
  standardCard, standardDeck, suitNames, value, zone, type DeepReadonly, type StateOf,
} from '@boardsmith/engine/stepped';

const HAND_SIZE = 5;

// What the game remembers, and who sees it.
const schema = defineSchema({
  stock: zone(standardCard, { see: 'nobody', kind: 'deck' }),
  hands: perSeat(zone(standardCard, { kind: 'hand' }), { see: 'owner' }),
  pile: zone(standardCard, { kind: 'pile', top: 'top' }),
  top: value<string>(),
  suit: value<string>(),
  turn: value<number>(),
});
type State = DeepReadonly<StateOf<typeof schema>>;

const cardsIn = (state: State, seat: number) => Object.entries(handOf(state.hands, seat));

function matching(state: State, seat: number): string[] {
  const { rank } = state.pile[state.top]!;
  return cardsIn(state, seat).flatMap(([id, card]) =>
    card.rank !== 8 && (card.rank === rank || suitNames[card.suit] === state.suit) ? [id] : []);
}

function eights(state: State, seat: number): string[] {
  return cardsIn(state, seat).flatMap(([id, card]) => (card.rank === 8 ? [id] : []));
}

const rules = rulesFor(schema);
const whoseTurn = (state: State) => state.turn;

const playCard = rules
  .move({
    label: 'Play a card',
    who: whoseTurn,
    when: ({ state, seat }) => matching(state, seat).length > 0 || 'No card in your hand matches the pile',
  })
  .choose('card', ({ state, seat }) => matching(state, seat), {
    prompt: 'Choose a card of the same suit or rank',
    zone: 'hands',
  })
  .apply(({ draft, seat, seats, picks, log }) => {
    const card = movePiece(handOf(draft.hands, seat), draft.pile, picks.card);
    draft.top = picks.card;
    draft.suit = suitNames[card.suit];
    draft.turn = nextSeat(seat, seats);
    log(`Seat ${seat} played the ${cardName(card)}.`);
  });

const playEight = rules
  .move({
    label: 'Play an eight',
    who: whoseTurn,
    when: ({ state, seat }) => eights(state, seat).length > 0 || 'You hold no eight',
  })
  .choose('card', ({ state, seat }) => eights(state, seat), { prompt: 'Choose an eight', zone: 'hands' })
  .choose('suit', () => Object.values(suitNames), 'Name the suit to play next')
  .apply(({ draft, seat, seats, picks, log }) => {
    movePiece(handOf(draft.hands, seat), draft.pile, picks.card);
    draft.top = picks.card;
    draft.suit = picks.suit;
    draft.turn = nextSeat(seat, seats);
    log(`Seat ${seat} played an eight and named ${picks.suit}.`);
  });

const draw = rules
  .move({
    label: 'Draw a card',
    who: whoseTurn,
    when: ({ state, seat }) =>
      matching(state, seat).length + eights(state, seat).length === 0 || 'You have a card you can play',
  })
  .apply(({ draft, seat, seats, random, log }) => {
    const stock = Object.keys(draft.stock);
    if (stock.length > 0) movePiece(draft.stock, handOf(draft.hands, seat), random.pick(stock));
    log(stock.length > 0 ? `Seat ${seat} drew a card.` : `Seat ${seat} had no card to draw.`);
    draft.turn = nextSeat(seat, seats);
  });

export const game = rules.game({
  name: 'Crazy Eights',
  players: { min: 2, max: 4 },
  setup: ({ newId, perSeat, random, seats }) => {
    const stock = standardDeck(newId);
    const [top, ...cards] = random.shuffle(Object.keys(stock));
    const pile = {};
    const { suit } = movePiece(stock, pile, top!);
    const hands = perSeat(() => ({}));
    cards.slice(0, seats * HAND_SIZE).forEach((id, i) => {
      movePiece(stock, handOf(hands, (i % seats) + 1), id);
    });
    return { stock, hands, pile, top: top!, suit: suitNames[suit], turn: 1 };
  },
  // Runs after every move: an empty hand wins, and an empty stock is refilled from the pile.
  after: (draft, { seats, log, end }) => {
    for (let seat = 1; seat <= seats; seat += 1) {
      if (Object.keys(handOf(draft.hands, seat)).length > 0) continue;
      log(`Seat ${seat} played their last card and wins.`);
      return end({ winners: [seat] });
    }
    if (Object.keys(draft.stock).length > 0) return;
    for (const id of Object.keys(draft.pile)) {
      if (id !== draft.top) movePiece(draft.pile, draft.stock, id);
    }
  },
  moves: { playCard, playEight, draw },
});
```

Your browser now shows a card table. Press a ringed card to play it. When nothing in your hand matches, press **Draw a card**.

You did not draw that table. BoardSmith made it from the rules, which have three parts:

- **The schema** lists what the game remembers and who sees it. `see: 'owner'` hides each hand from the other players, and `kind` says how to show it.
- **The moves** each say who may make them, when, what there is to choose, and what happens. BoardSmith offers players only the choices you list here.
- **The game** says how many can play, how it starts and how it ends.

## Change a rule while you play

Play a few cards. Then find this line near the top of the file, change the 5 to a 7, and save:

```ts
const HAND_SIZE = 5;
```

Everyone now has two more cards, and your game carries on. BoardSmith played your moves again under the new rules. If one of them no longer fits, it drops that move and the ones after it, and says so at the top of the page.

<!-- motion: edit-while-you-play -->
> **Edit while you play.** A game is four moves in: a house, a tree, a tower and a tree. The rule that a tree scores one point is changed to two and saved, and the same four moves are played again under the new rule. Seat 2, who placed both trees, now has four points instead of two. Every move still fits, so the game carries on with a fifth. Then another rule is changed to allow no towers and saved. The tower, which was the third move, no longer fits, so it and the two moves after it are dropped.

This is how you write a game with BoardSmith: play, change a rule, keep playing. If you use a coding agent, start it in this folder and ask for the change you want. The `AGENTS.md` there teaches it BoardSmith.

## Test it

The starter's test is still about stones. Replace everything in `tests/game.test.ts` with one that plays a short game from a hand you choose:

<!-- typecheck: game tests/game.test.ts -->
```ts
import { expect, it } from 'vitest';
import { table } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

it('plays a card, an eight and a draw, and ends with the last card', () => {
  const played = table(game, {
    seats: 2,
    data: {
      stock: { a: { rank: 5, suit: 'C' }, b: { rank: 6, suit: 'C' } },
      hands: {
        1: { c: { rank: 9, suit: 'H' }, d: { rank: 2, suit: 'D' } },
        2: { e: { rank: 8, suit: 'C' }, f: { rank: 13, suit: 'S' } },
      },
      pile: { g: { rank: 4, suit: 'H' } },
      top: 'g',
      suit: 'hearts',
      turn: 1,
    },
  });
  expect(played.refusal(1, 'playCard', { card: 'd' })).toMatch(/./);
  played.play(1, 'playCard', { card: 'c' });
  played.play(2, 'playEight', { card: 'e', suit: 'spades' });
  played.play(1, 'draw');
  played.play(2, 'playCard', { card: 'f' });
  expect(played.result()).toEqual({ winners: [2] });
});
```

In the terminal, press Ctrl+C to stop the game, then run the test:

```bash
npx boardsmith test
```

It ends with "All tests passed!" BoardSmith also played random games of its own, and checked that no player was told anything about the cards they cannot see.

## Share it with friends

The game's listing still describes the stones too. Replace everything in `boardsmith.json`:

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

Then sign in:

```bash
npx boardsmith login
```

This opens [shufflewick.pub](https://shufflewick.pub), where your friends will play. Log in or make an account. If you have no publisher yet, which is the name your games appear under, the page links to a form that makes one. Then come back to the page and press **Approve**.

Back in the terminal, `login` has printed the command that puts your game online, with your publisher in place of `your-publisher`. Run it:

```bash
npx boardsmith publish --prod --preview --publisher your-publisher
```

It prints your game's link. Now start a table:

1. Open the link and press **Play**.
2. Press **Copy link**, or **Invite a friend** on a phone, and send that link to your friends.
3. Your friends open it, type a name and press **Join**. They need no account.
4. When everyone is in, press **Start Game**.

Send friends the table's link rather than the game's. Anyone can open the game's link and see the game, but it asks them to log in before they can play. Nobody can find your game without a link.

## Where to go next

- [Your game's project](./project.md): what each file is for, and everything `boardsmith dev` can do.
- [Writing rules](./rules.md) and [the standard kit](./kit.md): everything a move can do, and helpers for cards, turns and grids.
- [Testing a game](./testing.md): more tests, and saving a game you played as one.
- [The game page](./ui.md): a board of your own, and making it [play well on a phone](./ui.md#playing-on-a-phone).
- [Bots](./bots.md): an opponent, so a visitor can play alone without an account.
- [Publishing a game](./publishing.md): cover art, and letting everyone find your game.
- [Persistent worlds](./persistent-worlds.md) and [real-time games](./realtime-games.md): the two other kinds of game.
