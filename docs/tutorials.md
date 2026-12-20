# Tutorials

A tutorial teaches a game by walking a new player through a short, fixed game. You write the moves
in order: the ones the learner makes, with the text that tells them what to do, and the ones the
other seats make. BoardSmith builds a tutorial page from them, plays it in the browser, and checks
in `boardsmith test` that every step can still be made.

This page assumes you have a game from [Getting started](./getting-started.md).

## Write a tutorial

Add `tutorial` to `rules.game`. Here is the game `boardsmith init --next` starts you with, a take-away
game where the seat that takes the last stone wins, with a three-step tutorial:

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, nextSeat, rulesFor, value } from 'boardsmith/next';

const schema = defineSchema({
  stones: value<number>(),
  turn: value<number>(),
  winner: value<number | null>(),
});

const rules = rulesFor(schema);

const take = rules
  .move({ label: 'Take stones', who: (state) => (state.winner === null ? state.turn : []) })
  .number('count', ({ state }) => ({ min: 1, max: Math.min(3, state.stones) }), 'How many stones to take')
  .apply(({ draft, picks, seat, log }) => {
    draft.stones -= picks.count;
    log(`Seat ${seat} took ${picks.count}.`);
    if (draft.stones === 0) draft.winner = seat;
    else draft.turn = nextSeat(seat, 2);
  });

export const game = rules.game({
  name: 'Last Stone',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, turn: 1, winner: null }),
  moves: { take },
  tutorial: {
    learner: 1,
    setup: () => ({ stones: 5, turn: 1, winner: null }),
    steps: [
      { move: 'take', picks: { count: 1 }, text: 'Take 1 stone. That leaves 4: whatever your opponent takes, you can take the rest.' },
      { seat: 2, move: 'take', picks: { count: 3 }, text: 'Your opponent takes 3.' },
      { move: 'take', text: 'Your opponent took 3, so 1 stone is left. Take it to win.' },
    ],
  },
});
```

The parts of a tutorial:

- `learner`: the seat the learner plays.
- `setup` (optional): the position the tutorial starts from, in place of the game's own setup. Use
  it to start close to what you want to teach. Without it, the tutorial starts from the game's setup.
- `steps`: the moves in order, at least one. A step names a `move` from the game's `moves` and its
  `text`.

A step with no `seat` is the learner's. Its `text` is what the learner is told to do. Its `picks`
say which picks the learner must make; a pick left out is the learner's own choice. The last step
above leaves `count` to the learner (there is only one stone, so only one choice).

A step with a `seat` is another seat's move. BoardSmith makes it for that seat, so it must name
every pick the move has.

Steps are typed from your moves: a step that names a move the game does not have, a pick the move
does not have, or a pick of the wrong type fails to compile. Renaming a move cannot leave a tutorial
behind.

## How it plays

- The tutorial starts with the fewest seats the game takes (`players.min`), and every seat it names
  must be one of them. A tutorial naming seat 3 of a two-seat game is refused when the rules load.
- Game options take their defaults.
- Random draws use the seed `tutorial`, so they come out the same every time. Write steps against
  the cards that seed deals, or give the tutorial its own `setup` with no randomness.
- Your `after` runs as in any game, after the setup and after every move.
- After each learner step, the steps of other seats that follow it are made at once, up to the next
  learner step. The learner never sees another seat's `text`: say what the other seats did in the
  next learner step's text, as the third step above does. Their moves' log lines appear in the
  message log as usual.
- The learner sees the normal table page, with the board and the Action Panel offering every move
  the rules offer. Any move or pick other than the one the step names is refused, and the step's
  text is shown as the reason.
- Undo takes back the learner's last step, together with the other seats' steps that followed it.
- After the last step the bar says "Tutorial complete." and the learner can only watch.

## The tutorial page

When the rules have a tutorial, `boardsmith build` writes `dist/ui/tutorial.html` beside the table
page. It shows a bar with "Step 2 of 3" and the current step's text above the game's own table page,
so your board, if you have one, is the board the tutorial uses. Do not write a `tutorial.html` of
your own: build and dev refuse a project that has one.

The tutorial page runs the rules in the browser. It needs no server, no other players and no bot,
and nothing it does is saved. On the platform, players open the same page from the game's page.

## Try it in dev

```bash
boardsmith dev --tutorial
```

This opens one tab on `/tutorial.html`, the page a build ships. Saving the rules reloads it from the
first step. `--tutorial` takes no lesson name and no `--players`, and it is refused for a game with
no tutorial.

## Test it

`boardsmith test` plays the tutorial through by itself, every step in order, and fails naming the
first step that cannot be made:

```
Step 2 of the tutorial ("Your opponent takes 3.") cannot be made: ...
```

When it plays a learner step that leaves a pick open, it makes the first option.

To check where the tutorial ends, play it in a test with `playTutorial`, which returns the final
state:

<!-- typecheck: game tests/tutorial.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { playTutorial } from 'boardsmith/next/testing';
import { game } from '../src/rules/index.js';

describe('the tutorial', () => {
  it('ends with the learner taking the last stone', () => {
    expect(playTutorial(game).data.winner).toBe(1);
  });
});
```

## Limits

- A game has one tutorial. There are no lessons or chapters.
- The steps are fixed. A learner step can leave picks open, but the tutorial cannot branch on what
  the learner chose, and the steps after it must still be legal.
- A step is one whole move. The text cannot point at a part of the board or a single pick.
- Other seats' moves are scripted. No bot plays them, and two seats cannot move at once: each step
  is one seat's move.
- No timers and no platform-run work run in a tutorial.
- A persistent world cannot have a tutorial.
