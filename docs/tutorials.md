# Tutorials

A tutorial teaches a game in lessons. Each lesson starts from a position of its own. It can walk
the learner through moves you write in order, with the text that tells them what to do, and then
set a goal the learner reaches however they like, against the game's bot or with the platform's
work settling what they did. BoardSmith builds a tutorial page from the lessons, plays them in the
browser, and checks in `boardsmith test` that every step can still be made.

This page assumes you have a game from [Getting started](./getting-started.md).

## Write a tutorial

Add `tutorial` to `rules.game`. Here is the game `boardsmith init` starts you with, a take-away
game where the seat that takes the last stone wins, with a bot and two lessons: one walks the
learner through three moves, the other has them play the bot until one of them takes the last
stone:

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, nextSeat, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({
  stones: value<number>(),
  turn: value<number>(),
  // Who won, for the bot's score and the lesson's goal to read.
  winner: value<number | null>(),
});

const rules = rulesFor(schema);

const take = rules
  .move({ label: 'Take stones', who: (state) => state.turn })
  .number('count', ({ state }) => ({ min: 1, max: Math.min(3, state.stones) }), 'How many stones to take')
  .apply(({ draft, picks, seat, log, end }) => {
    draft.stones -= picks.count;
    log(`Seat ${seat} took ${picks.count}.`);
    if (draft.stones > 0) {
      draft.turn = nextSeat(seat, 2);
      return;
    }
    draft.winner = seat;
    end({ winners: [seat] });
  });

export const game = rules.game({
  name: 'Last Stone',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: 15, turn: 1, winner: null }),
  moves: { take },
  bot: {
    fill: (view) => view,
    score: (state, seat) => (state.winner === null ? 0.5 : state.winner === seat ? 1 : 0),
  },
  tutorial: {
    learner: 1,
    lessons: [
      {
        id: 'last-stone',
        title: 'Taking the last stone',
        setup: () => ({ stones: 5, turn: 1, winner: null }),
        steps: [
          { move: 'take', picks: { count: 1 }, text: 'Take 1 stone. That leaves 4: whatever your opponent takes, you can take the rest.' },
          { seat: 2, move: 'take', picks: { count: 3 }, text: 'Your opponent takes 3.' },
          { move: 'take', text: 'Your opponent took 3, so 1 stone is left. Take it to win.' },
        ],
      },
      {
        id: 'beat-the-bot',
        title: 'Beating the bot',
        setup: () => ({ stones: 9, turn: 1, winner: null }),
        bot: 'easy',
        goal: {
          text: 'Leave your opponent a multiple of 4 each turn, and take the last stone.',
          outcome: (state) => (state.winner === null ? null : state.winner === 1 ? { passed: 'You took the last stone.' } : { failed: 'The bot took the last stone. Leave it a multiple of 4.' }),
        },
      },
    ],
  },
});
```

The parts of a tutorial:

- `learner`: the seat the learner plays in every lesson.
- `lessons`: at least one, in the order the tutorial page offers them. A learner may start any of
  them, in any order.

The parts of a lesson:

- `id`: names the lesson in a link to it. Keep it once the game is published, so links keep
  working. Two lessons cannot share one.
- `title`: the lesson's name, as the learner chooses it.
- `setup` (optional): the position the lesson starts from, in place of the game's own setup. Use
  it to start close to what you want to teach. Without it, the lesson starts from the game's setup.
- `steps` (optional): moves in order, each naming a `move` from the game's `moves` and its `text`.
- `goal` (optional): what the learner does once the steps are made, playing any move the rules
  allow. Its `text` tells them what to do, and its `outcome` reads the state and returns
  `{ passed: text }`, `{ failed: text }`, or `null` while the lesson goes on.
- `bot` (optional): once the steps are made, the game's bot plays every other seat with a move that is not `optional` open (see [Move options](./rules.md#move-options)), searching at
  this level (`'easy'`, `'medium'` or `'hard'`; see [Bots](./bots.md)). The game must have a bot.

A lesson has steps, a goal, or both. One with steps and no goal is passed once its last step is
made.

A step with no `seat` is the learner's. Its `text` is what the learner is told to do. Its `picks`
say which picks the learner must make; a pick left out is the learner's own choice. The last step
of the first lesson above leaves `count` to the learner (there is only one stone, so only one
choice).

A step with a `seat` is another seat's move. BoardSmith makes it for that seat, so it must name
every pick the move has.

Steps are typed from your moves: a step that names a move the game does not have, a pick the move
does not have, or a pick of the wrong type fails to compile, and so does a lesson with neither
steps nor a goal. Renaming a move cannot leave a tutorial behind.

## How it plays

- Each lesson starts with the fewest seats the game takes (`players.min`), and every seat a lesson
  names must be one of them. A tutorial naming seat 3 of a two-seat game is refused when the rules
  load.
- Game options take their defaults.
- Random draws use the seed `tutorial`, so they come out the same every time. Write steps against
  the cards that seed deals, or give the lesson its own `setup` with no randomness.
- Your `after` runs as in any game, after the setup and after every move.
- After each learner move, the page makes what follows it at once, up to the learner's next move:
  the work the game waits on, run to its result as the platform runs it; the other seats' steps;
  and once the steps are made, the bot's moves. The learner never sees another seat's step `text`:
  say what the other seats did in the next learner step's text, as the third step above does.
  Their moves' log lines and events reach the board as usual.
- Once the steps are made, a lesson with a goal reads its `outcome` after every move and work.
  When the game ends while `outcome` is still `null`, the lesson is failed.
- A lesson whose goal leaves another seat a move that is not `optional` with no `bot` to make it stops with an error
  naming the seat: give the lesson a bot, or script the move as a step.
- The learner sees the normal table page, with the board and the Action Panel offering every move
  the rules offer. During the steps, any move or pick other than the one the step names is
  refused, and the step's text is shown as the reason.
- Undo takes back the learner's last move, together with what was made after it.
- Once a lesson is passed or failed, the bar says how it went and the learner can only watch,
  retry it or choose another lesson.
- No timer runs in a lesson.

## The tutorial page

When the rules have a tutorial, `boardsmith build` writes `dist/tutorial.html` beside the table
page. Its bar holds a list of the lessons (shown when there is more than one), a Retry button that
starts the lesson again from its own position, "Step 2 of 3" while the steps run, and the text to
follow. Below it is the game's own table page, so your board, if you have one, is the board the
tutorial uses. Do not write a `tutorial.html` of your own: build and dev refuse a project that has
one.

`tutorial.html?lesson=<id>` starts the lesson with that id, so a link can go straight to it, and
choosing a lesson puts its id in the page's address. A link naming no lesson of the tutorial starts
the first and says so.

The tutorial page runs the rules in the browser, and the lessons' work and bot with them. It needs
no server and no other players, and nothing it does is saved. A lesson runs in a worker beside the
page, so while the bot searches the bar says the bot is thinking, still offers Retry and the lesson
list, and the learner's moves and Undo wait for the bot's reply. The bot's moves arrive with the
learner's move, so a lesson's bot does not wait for the board's playback.

When a lesson cannot go on (its setup, a scripted step, its goal, the work or the bot throws, or
the bot keeps moving: 50 bot moves in a row with no learner move between stop it), the bar says
why and the learner can retry it or choose another lesson. On the platform, players open the
same page from the game's page, and the page tells the platform the tutorial is complete once every
lesson is passed, in any order.

## Try it in dev

```bash
npx boardsmith dev --tutorial
```

This opens one tab on `/tutorial.html`, the page a build ships. Choose a lesson in its bar, or add
`?lesson=<id>` to the address. Saving the rules reloads the page. `--tutorial` takes no `--players`
and no `--bot` (a lesson's `bot` plays the other seats), and it is refused for a game with no
tutorial.

## Test it

`boardsmith test` starts every lesson and plays its steps through, in order, and fails naming the
first step that cannot be made:

```
Step 2 of the lesson "last-stone" ("Your opponent takes 3.") cannot be made: ...
```

When it plays a learner step that leaves a pick open, it makes the first option. It cannot play a
goal, which the learner reaches their own way.

Play a lesson in a test with `playLesson(game, id)`, which plays its steps through as `boardsmith
test` does. Read where they end from its `data`, make the learner's own moves after them with
`play`, which runs the work and the bot's answers they lead to, and read how the lesson went from
`outcome`:

<!-- typecheck: game tests/tutorial.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { playLesson } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

describe('the tutorial', () => {
  it('ends the first lesson with the learner taking the last stone', () => {
    expect(playLesson(game, 'last-stone').data.winner).toBe(1);
  });

  it('passes the bot lesson for a learner who leaves the bot a multiple of 4', () => {
    const lesson = playLesson(game, 'beat-the-bot');
    lesson.play('take', { count: 1 });
    while (lesson.outcome === null) lesson.play('take', { count: lesson.data.stones % 4 || 1 });
    expect(lesson.outcome).toEqual({ passed: 'You took the last stone.' });
  });
});
```

## Limits

- The steps are fixed. A learner step can leave picks open, but the steps cannot branch on what the
  learner chose, and the steps after it must still be legal. Put play that may go any way in the
  lesson's goal.
- A step is one whole move. The text cannot point at a part of the board or a single pick.
- During the steps, other seats' moves are scripted, and each step is one seat's move. The bot
  plays only once the steps are made.
- No timer runs in a lesson.
- The page does not remember which lessons a learner passed once it is closed.
- A persistent world cannot have a tutorial.
