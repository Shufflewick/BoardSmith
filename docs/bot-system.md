# Bot System

BoardSmith includes a game-agnostic bot system using Monte-Carlo Tree Search (MCTS). The bot works with any game without game-specific tuning.

## Overview

The `boardsmith/bot` package provides:
- **MCTSBot**: MCTS-based bot player
- **Difficulty presets**: easy, medium, hard
- **Custom objectives**: Guide bot behavior for specific games

## How MCTS Works

Monte-Carlo Tree Search builds a game tree by repeatedly:

1. **SELECT**: Walk down the tree using UCT (Upper Confidence Bound for Trees) to balance exploration vs exploitation
2. **EXPAND**: Try one unexplored action from a leaf node
3. **PLAYOUT**: Random moves until game ends (or depth limit)
4. **BACKPROPAGATE**: Update win counts back up the tree

After many iterations, the bot chooses the most-visited child of the root (robust choice).

## Basic Usage

### Using the CLI

The easiest way to add bot players is via the CLI:

```bash
# Player 1 is a bot (medium difficulty)
boardsmith dev --bot 1

# Players 1 and 3 are bots
boardsmith dev --bot 1 3

# Set difficulty level
boardsmith dev --bot 1 --bot-level hard

# Custom iteration count
boardsmith dev --bot 1 --bot-level 50
```

### Difficulty Levels

| Level | Iterations | Playout Depth | Timeout | Parallel |
|-------|-----------|---------------|---------|----------|
| easy | 100 | 2 | 1000ms | - |
| medium | 300 | 3 | 1500ms | - |
| hard | 500 | 4 | 2000ms | 2 |

A game whose positions offer many moves can set its own search size per level with `levels` in its bot strategy, and every host that builds the bot (the session host, `simulate`, `bot-strength`) uses it. A level left out keeps the table's values. Raise `timeout` with `iterations`, or the clock cuts the larger search short. Hard splits its iterations across `parallel` searches, so `iterations: 1200` there runs two searches of 600 steps; set `parallel: 1` to search one tree of 1200.

```typescript
export const bot: BotStrategy = {
  objectives,
  levels: {
    medium: { iterations: 600 },
    hard: { iterations: 1200, playoutDepth: 5, timeout: 4000, parallel: 1 },
  },
};
```

Seat numbers are 1-indexed everywhere: `--bot 1` makes the first seat a bot, and `--bot 0` is rejected.

### Programmatic Usage

The examples on this page use `MyGame`, a game class like this one. A real game also registers its elements, actions and flow; [Getting Started](./getting-started.md) builds one.

<!-- typecheck: game src/game.ts -->
```typescript
import { Game } from 'boardsmith';

export class MyGame extends Game<MyGame> {}
```

<!-- typecheck: game src/play.ts -->
```typescript
import { createBot } from 'boardsmith/bot';
import { MyGame } from './game.js';

const game = new MyGame({ playerCount: 2 });

// Create a bot for player 1
const bot = createBot(
  game,                    // Game instance
  MyGame,                  // Game class constructor
  'my-game',               // Game type identifier
  1,                       // Player position (1-indexed)
  'hard'                   // Difficulty level or iteration count
);

// Get the bot's move: null when its view of the game offers it nothing to search
const move = await bot.play();
if (move) {
  console.log(`Bot plays: ${move.action}`, move.args);

  // Execute the move
  game.continueFlow(move.action, move.args, 1);
}
```

## Custom Objectives

For games where win/loss isn't sufficient guidance, you can define objectives that give the bot partial credit during playouts.

### Defining Objectives

<!-- typecheck: game src/objectives.ts -->
```typescript
import { Piece, Space, type Game } from 'boardsmith';
import { createBot, type BotStrategy } from 'boardsmith/bot';
import { MyGame } from './game.js';

const piecesOf = (g: Game, seat: number) => g.all(Piece).filter((piece) => piece.player?.seat === seat);

const myGameBotStrategy: BotStrategy = {
  objectives: (game: Game, playerIndex: number) => ({
    // Positive weight = good for the player
    controlCenter: {
      checker: (g, p) => {
        const inCenter = g.first(Space, 'center')?.all(Piece).filter((piece) => piece.player?.seat === p) ?? [];
        return Math.min(inCenter.length / 2, 1); // partial credit for one piece
      },
      weight: 0.3,
    },

    // Negative weight = bad for the player
    lastPiece: {
      checker: (g, p) => (piecesOf(g, p).length === 1 ? 1 : 0),
      weight: -0.5,
    },

    // Material advantage
    materialAdvantage: {
      checker: (g, p) => {
        const myPieces = piecesOf(g, p);
        const oppPieces = g.all(Piece).filter((piece) => piece.player !== undefined && piece.player.seat !== p);
        return myPieces.length > oppPieces.length ? 1 : 0;
      },
      weight: 0.4,
    },
  }),
};

// Use with createBot
const game = new MyGame({ playerCount: 2 });
export const bot = createBot(game, MyGame, 'my-game', 1, 'medium', myGameBotStrategy);
```

### Objective Evaluation

Each `checker` returns an achievement level from 0 to 1: 0 means not achieved,
1 means fully achieved, and values between give partial credit. Return `1` or
`0` for a yes/no objective.

When a playout stops before the game ends, the bot scores the position as the
sum of `weight x checker` over all objectives. It then scales that sum to the
range 0.1 to 0.9: the lowest possible sum (every negative-weight objective fully
achieved, every positive one not) maps to 0.1, and the highest possible sum maps
to 0.9. The score is 0.5 when there are no objectives, or when every weight is 0.

A playout that reaches the end of the game scores each seat from its own
result: 1 if it won, 0.5 when the game declares a draw (`isDraw()`), and 0
otherwise. A finish with no winners and no declared draw is a loss for everyone
(#1665), so teammates in a cooperative game are not expected to steer toward it.
Before the end, another seat's score is taken as the opposite of the bot's
(#1679), unless the strategy sets `sharedObjectives: true`. Set it in a
cooperative game, where every seat shares the bot's objectives, so a teammate
is expected to help the party rather than work against it (#1838).

A finished game whose result is certain is solved, and solved results pass up
the tree: a seat is expected to take a solved ending it wins, and is not assumed
to take one it does not, so a line counts as a forced loss only when the seat
choosing it gains from that ending (#1679).

## Choosing the moves the bot searches

`candidateMoves` decides which moves the search considers for a seat, wherever
it lists them: the root, every tree node (including each world's refresh under
a `determinize` sampler) and every playout. It is the one hook that can leave a
move out of the search; `threatResponseMoves` with `urgent: true` reaches only
the root, `moveOrdering` only orders, and `playoutPolicy` only picks within a
playout. The other hooks see only the moves it returns.

It is handed the search's copy of the game, the seat whose moves are listed
(not always the bot's own) and `listMoves`, which lists every move the search
would otherwise consider. Filter that listing to leave moves out, or return the
game's own short list without calling `listMoves`, which spares the full
enumeration of an action with a large or open-ended set of args. To spare only
such an action, list the rest with `listMoves({ except: ['reEquip'] })` and add
that action's moves yourself (#2015): a wide pick listed in full at every node
and playout step can cost more than the rest of the search. Naming an action
the game does not have throws. In the moves
this hook, `moveOrdering`, `playoutPolicy` and `threatResponseMoves` see, a
`chooseElement` or `chooseElements` pick is the element's id, and a `chooseFrom`
value holds the search copy's element itself, so a hook reads its fields; build
a move the same way. The bot hands its chosen move out, to `hintTargetFromMove`
too, with that element as `{ id, className }`. Return only legal moves: the bot can choose any move
it is given, so an illegal one can reach the engine as the bot's move.

In a simultaneous step, once the search has made a move in it, the copy a seat's
moves are listed against holds that seat's own moves in the step and none of the
other seats' (#1563). So it never shows a seat the others' picks, and its
`getFlowState()` holds the follow-up the seat's last move returned, which is how
the hook reads that follow-up's args (`followUpForSeat(game.getFlowState(), seat)`).
The copy makes each move with the world's randomness and element ids, but a
draw from state another seat already changed in the step (a shared deck) can
come out differently there, since the copy hides that seat's pick; the world
then refuses the seat's later moves that name what the copy drew. That costs
search effort below the root, never the legality of the move the bot plays (#1570),
and logs no refused-pick warning, which is kept for a live pick (#1809).

Return an empty list to say the seat waits (#1537). For the bot's own seat the
bot makes no move now, and is not reported as stalled. The host asks it again
when the game changes, or when the step clock says its moves have: a
`game.stepOpenFor()` read made while listing them (in a `disabled` or
`validate` rule) names the instant its answer changes, and the host puts that
instant on the turn boundary as `turnBoundary.reofferAt`, so the same timer
that re-offers a greyed action wakes the bot (see `game.stepOpenFor(ms)` in
[actions-and-flow.md](./actions-and-flow.md)). That is how a bot holds out for
an action refused during the first part of a timed step instead of giving it
up. Below the root, a seat with no moves has none at that position. Under
`boardsmith simulate` and the benchmark time passes only when a bot waits on
the clock (#1541): the other seats move first, and once every seat that can
move waits, they move their clock to the earliest instant waited for and ask
again, so the bot plays the action it waited for. They run no deadlines. A wait with no instant holds the seat until
another seat moves, as a host does (#1719); when every seat that can move waits
with no instant, nothing would wake them, so the game stops and names them. The narrated demo, which
makes one move after another, stops when a bot waits and says why.

<!-- typecheck: game src/wait-for-level-up.ts -->
```typescript
import type { BotStrategy } from 'boardsmith/bot';

export const botStrategy: BotStrategy = {
  // Level up once the playback lets us; until then wait, rather than end the round without it.
  candidateMoves: (game, seat, listMoves) => {
    const moves = listMoves();
    const levelUp = moves.filter((move) => move.action === 'levelUp');
    if (levelUp.length > 0) return levelUp;
    const levelled = (game as unknown as { levelledUp: number[] }).levelledUp.includes(seat);
    return levelled ? moves : [];
  },
};
```

<!-- typecheck: game src/candidate-moves.ts -->
```typescript
import type { BotStrategy } from 'boardsmith/bot';

export const botStrategy: BotStrategy = {
  // Moving a pack bought this round is legal without limit and never worth searching.
  candidateMoves: (_game, _seat, listMoves) => {
    const moves = listMoves();
    const useful = moves.filter((move) => move.action !== 'movePack');
    return useful.length > 0 ? useful : moves;
  },
};
```

## Example: Checkers Bot

A simplified version of the Checkers game's `bot.ts`:

<!-- typecheck: game src/checkers-bot.ts -->
```typescript
import { Piece, Space, type Game } from 'boardsmith';
import type { BotStrategy } from 'boardsmith/bot';

class CheckerPiece extends Piece {
  isKing = false;
}

// Seats are 1-indexed: in a two-player game the opponent of 1 is 2.
const opponentOf = (seat: number) => (seat === 1 ? 2 : 1);
const countPieces = (g: Game, seat: number) => g.all(CheckerPiece).filter((p) => p.player?.seat === seat).length;
const countKings = (g: Game, seat: number) =>
  g.all(CheckerPiece).filter((p) => p.player?.seat === seat && p.isKing).length;
const getCenterCells = (g: Game) => g.all(Space).filter((cell) => cell.name?.startsWith('center') === true);

export const checkersBotStrategy: BotStrategy = {
  objectives: (game: Game, playerIndex: number) => ({
    // Having more pieces is good
    morePieces: {
      checker: (g, p) => {
        const myPieces = countPieces(g, p);
        const oppPieces = countPieces(g, opponentOf(p));
        return myPieces > oppPieces ? 1 : 0;
      },
      weight: 0.5,
    },

    // Having kings is good
    hasKings: {
      checker: (g, p) => {
        const myKings = countKings(g, p);
        return myKings > 0 ? 1 : 0;
      },
      weight: 0.3,
    },

    // Controlling the center is good
    centerControl: {
      checker: (g, p) => {
        const myPiecesInCenter = getCenterCells(g).filter((cell) =>
          cell.all(CheckerPiece).some((piece) => piece.player?.seat === p),
        );
        return myPiecesInCenter.length >= 2 ? 1 : 0;
      },
      weight: 0.2,
    },
  }),
};
```

## Integration with the session host

Every host runs bots the same way: the game definition's `bot` field carries
the game's `BotStrategy`, and the host's roster says which seats a bot plays.
`SnapshotSessionHost` takes the roster with `host.setBotSeats(seats)`, and
`createHeadlessSession` takes it as its third argument:

```typescript
// createHeadlessSession comes from 'boardsmith/testing', and gameDefinition from
// your src/rules/index.ts: its `bot` field is myGameBotStrategy

const session = createHeadlessSession(
  gameDefinition,
  { playerCount: 2, playerNames: ['You', 'Computer'] },
  [{ seat: 2, level: 'hard' }], // seat 2 is a bot at 'hard' level
);
await session.start();

// After every move the host runs its bot pump, so seat 2 plays whenever it is
// due; `send` resolves once it has. start() does not run the pump; when a bot
// seat moves first, run it once:
await session.host.runBotTurns();
```

> Each roster entry names a seat (seats are 1-indexed) and an optional `level`.
> The game's custom objectives and threat hooks go in the definition's `bot`
> field, which every op that builds a bot reads.

A bot moves when the game hands it a turn. In a step where every seat moves
at once, a bot waits until every seat no bot plays that is due in the step has
made a move in it, so it acts after the humans have checked in; a deadline that
hands an idle seat to a bot (`convertSeatToBot`) or closes it with the idle
action (`expireSeat`) then lets the bots move, and an `expireSeat` for a bot
seat lets that bot make its own move first (#1842). `setBotSeats` still says
only which seats a bot plays.

A move the game refuses is
reported once on the console, naming the seat and the game's reason. The bot is
not asked again until the game changes (or, for a seat whose strategy chose
to wait, until the step clock says its moves have), so a refused move never turns into a
retry loop. `boardsmith dev`'s host behaves the same way, and holds back only
the seat whose move was refused: other bot seats keep playing (#421).

A search or move refused for any other reason (the platform's executor, say)
stops the bots, unless the table moved since the search, when the bot just
searches again: `runBotTurns()` rejects, or the host's `onBackgroundError` is
handed the error, with a `BotRunRefusedError` that carries the refused
`OpFailure` as `refusal` and the seats as `seats` (#1527, #1531). Wake the bots
again with `runBotTurns()` on your own backoff. Any other error is a crash.

## BotConfig Options

```typescript
interface BotConfig {
  /** Number of MCTS iterations (higher = stronger but slower). Default: 300 */
  iterations: number;

  /** Maximum playout depth before evaluating position. Default: 3 */
  playoutDepth: number;

  /** Random seed for reproducible behavior */
  seed?: string;

  /** Run async to yield to event loop (prevents UI freezing). Default: true */
  async?: boolean;

  /** Maximum time in milliseconds before returning best move found. Default: 2000 */
  timeout?: number;

  /** Number of ensemble searches, run one after another and sharing `timeout`. Default: 1 */
  parallel?: number;
}
```

## Performance Considerations

1. **Iteration count**: More iterations = better play, but slower. The default presets are tuned for responsiveness.

2. **Playout depth**: Deeper playouts give more accurate evaluations but take longer. 3-5 is usually sufficient.

3. **Timeout**: The timeout ensures the bot always returns within a reasonable time, even if iterations haven't completed. A parallel bot (`parallel > 1`) runs its searches one after another within that one timeout: each gets an equal share of the time left, so a `hard` move takes at most its 2000 ms, not 2000 ms per search.

4. **Branching factor**: Games with many possible moves per turn will have fewer iterations explored per move. Below the root, each action contributes at most 20 of its moves, drawn from the bot's own random source, and the root keeps at most 20 in all. An action's moves are the product of its selections, so enumeration tries at most 10,000 values for one action, counting each value of each selection under every pick before it, refused ones too (#691). Each combination of a `multiSelect` counts (#692). For an action with more, the bot draws its 20 by picking each selection's value at random instead of listing every move, in at most 40 draws (a draw the rules refuse is drawn again), and warns once in development how many moves it is searching. A `multiSelect` is drawn by choosing a size at random, then that many of its choices. A seeded bot draws the same moves every time. Each pick is even across the values on offer, so when a later selection depends on an earlier one, moves under narrower branches come up more often.

5. **Game complexity**: Simple games (Hex, Checkers) work well. Complex games (Cribbage with many scoring possibilities) may need custom objectives.

6. **Saved copies**: Every search step restores the search game whole and then makes the moves down the tree path again, which is most of a step's time where moves are costly (checkers, chess). So the search keeps a saved copy of the game at the tree nodes it walks through, as the JSON of a snapshot, and a step restores from the deepest saved copy on its path instead of from the root (#633). The copies change only the speed: a seeded search chooses the same move with them as without. The budget is 32 MiB for each search (a quarter of a 128 MB Workers isolate), not per bot or per game: one search's copies are all dropped when it ends, before the next search starts. Past the budget, steps make the moves again from the deepest copy they have. A game with a `determinize` sampler keeps no copies at all, and every step starts from the root as before, because each step searches its own sampled world. In other games no copy is kept below a move that drew from the game's random source (the position depends on the draw) or inside a step every seat takes at once; steps there resume from the deepest copy saved above that point and make the moves below it again.

## Measuring bot speed

`scripts/bench-bot/run.mjs` measures how fast the bot searches, and where its
time goes, against the BoardSmith in the checkout it is run from (#630):

```bash
node scripts/bench-bot/run.mjs                   # the catalogue table games, from ~/BoardSmithGames
node scripts/bench-bot/run.mjs chess hex-19      # some of them
node scripts/bench-bot/run.mjs ~/path/to/a-game  # any game project, at its smallest table
node scripts/bench-bot/run.mjs --out docs/bot-speed-baseline.md
```

The catalogue is checkers, chess, cribbage, go-fish (4 players), hex at 11 and
19, and seven (7 players). The games are only read, and every game's
`boardsmith` imports are bundled from this checkout, whatever
copy of BoardSmith the game itself uses.

For each game it plays one seeded game of random moves, picks an early, a
middle and a late position (a tenth, half and nine tenths of the way in, at a
ply where the seat to move has a choice), and at each one runs:

- **each difficulty preset**, with its timeout, as a game plays it: the search
  steps it finished, the ms it took and the steps per second. Under a timeout
  the step count is the speed measurement, and it moves with the machine's load.
- **a fixed 300-step search** with a seed and no timeout, so its work is the
  same on every run and on every machine, and it must choose the same move each
  time. It runs twice. The first run gives its ms and steps per second. The
  second is profiled, and gives how its time splits into parts: rebuilding the
  search game from the root snapshot or a saved copy (and saving the copies),
  listing legal moves, applying moves,
  re-applying moves down the tree path, scoring (objectives and end-of-game
  results) and the determinize hook, with the rest as "other". "lookup" is the
  share spent in element tree walks (`ElementCollection._finder`), which happen
  inside the other parts. The bench stops with an error if the two runs differ
  in steps or chosen move.

Beside each step count, "scored" is how many of those steps were scored. The
rest were thrown away because a move in them changed the game and then failed
(see "Hidden information" below). A search whose scored count is far below its
steps chose its move on almost nothing, however fast it ran (#669).

It always measures in production mode, where `isDevMode()` is false, as in a
worker child, whatever `NODE_ENV` the shell has. Development mode makes the bot
up to 1.7 times slower (#628), and the report refuses to print numbers taken in
it. The split is taken by wrapping the bot's methods for the length of the
profiled run only, so the bot has no timers in it otherwise. The wrappers cost
time of their own, most of it timing lookups, which is why the headline ms and
steps per second come from the run without them: a change that cuts lookups
would otherwise also cut the wrappers' cost and look faster than it is.

**For a bot speed ticket:** run the bench on `main` and on your branch, on the
same machine, close together, and put both tables in the ticket. The fixed
search's steps and chosen move must not change unless the ticket means to change
the search; its ms, steps per second and part shares are the gain. Check the
load average the report prints: every timed number moves with the machine's
load. Two back-to-back runs on a shared machine (#630's baseline run, at a load
of 5 to 7, and the one before it, which started as the load fell from about
130) gave identical fixed searches, and preset step counts within 10% for
hex at both sizes and for the games that finish their budget, but 16% to 62%
apart for chess and checkers, whose fixed search times also differed by up to 3
times at single positions. So run both sides more than once when the machine
is busy, and trust a gain only when it is larger than the spread between runs. When a change lands, write a new baseline
with `--out docs/bot-speed-baseline.md` and commit it with the change.

## Measuring bot strength

`boardsmith bot-strength` measures how well the bot plays, and fails unless it
plays better than its opponents (#1833):

```bash
boardsmith bot-strength                                   # mcts:medium against random, every player count
boardsmith bot-strength --bot mcts:easy                   # the weakest preset
boardsmith bot-strength --bot mcts:hard --against mcts:easy --players 2
boardsmith bot-strength --against <name>                  # a policy src/sim/index.ts exports as <name>
```

At each player count it plays `--games` games (20 by default) with the bot in
seat 1 and `--against` in every other seat, then the same seeds with the bot in
seat 2, and so on, and once more with every seat playing `--against`. For each
seed it takes the bot seat's share of the win minus the same seat's share with
every seat playing `--against`, averaged over the seats the bot took, so a seat's
own advantage and the seed's luck count the same on both sides. The bot passes a
player count when the low end of the 95% interval of the mean of those paired
gains is above 0 and the seeds it did better on outnumber those it did worse on
by more than chance allows (an exact one-sided sign test at 2.5%, so a few lucky
seeds cannot pass it, #1837). A win shared by several seats counts a part to each,
so a cooperative game is measured too, even one random play already wins most of.
When every seat won every game playing `--against` (a score-attack solo game, where the one
seat always wins) and in every game the bot played, win share cannot show
anything, so the count is measured by the first `finalScore` metric
`gameDefinition.metrics` declares, a higher score taken as better, paired the same
way: the bot passes on its seat's score minus the same seat's score with every
seat playing `--against`, seed by seed, by the same two tests.
A game that declares no `finalScore` metric fails such a count, and the command
says the comparison has no room to show a difference: declare one, or record the
result as it is, since no change to the bot can pass it. `--bot`
and `--against` take any `boardsmith simulate` policy name. The command exits 1
when the bot is not shown to be stronger at some player count, or a game did not
finish, and prints `--seed` so the same games can be played again.

A fail at a small `--games` can be noise: more games narrow the interval. A
bot that still fails needs better hooks (objectives, a playout policy, or a
`determinize` sampler in a game with hidden information).

## Tuning objective weights

`boardsmith evolve-bot-weights` tunes the weights of the objectives the game's
bot already plays with, `gameDefinition.bot.objectives`. Run it from the game
project:

```bash
npx boardsmith evolve-bot-weights --generations 5 --population 20
```

It bundles the rules from source, together with the benchmark, into a fresh
`.boardsmith/evolve-bot-weights-tmp-<run>/` (removed when it ends), reads the
weights of the objectives in the rules directory's `bot.ts`, evolves them with a
µ+λ strategy by benchmarking the game's own bot in worker threads, and writes
the new weights back into that `bot.ts` only if they are confirmed stronger (see
below). Each candidate is played with the game's objectives function, its
checkers unchanged and only the weights replaced by id. The command refuses a
game whose `gameDefinition` has no `bot.objectives`, a weight not written as a
number, an id two objectives share, and a weight whose id the objectives
function does not return, before any game is played. Every other byte of
`bot.ts` is kept.

### How weights are nudged

Each mutation nudges every weight by a random amount in proportion to its own
size, so a weight of 50 and a weight of 2 each move by about the same fraction
(#1029). Only the ratios between weights matter to the bot, so a fixed nudge
would barely move the large weights and swamp the small ones. A weight below 1,
including one an earlier run wrote back with a decimal such as 0.3, is
deliberately nudged by a fixed amount instead of in proportion, so that a zero
weight can still move.

The nudge starts at 20% of the weight. The first parents are nudged by half of
it, and it shrinks by 10% each generation for a finer search.

### Confirming an improvement

The search scores about 125 candidates on 50 games each and picks the highest.
Scores that noisy make the highest one lucky: when no candidate is stronger
than the original, the best still scores around 68% against the original's
50% (#870). So before keeping the pick, the command plays it and the original
again, on 400 new games each that the search never played, the same games for
both. Like every benchmark, they are shared out across the worker pool one game
at a time (#1307), and a seeded run plays the same games on any machine. The
pick is kept only if it wins a one-sided two-proportion test at 5%: a pick no
stronger than the original is kept at most about 1 run in 20, and a pick 10
points stronger is kept about 88% of the time (15 points: about 99%).
Otherwise `bot.ts` is left as it was. A kept pick's weights are written to
`bot.ts` exactly as measured, unrounded. The reported improvement is the
confirmation's, not the search score.

### Reproducible runs

By default each run draws a fresh seed for mutation and for the benchmark
games, so every run and every generation plays new games, and every bot search
is unseeded and cut off by the clock. Two runs with the same settings therefore
give different weights. Pass `--seed` for a run you can repeat (#699):

```bash
npx boardsmith evolve-bot-weights --generations 5 --population 20 --seed tuning-1
```

The seed drives mutation and selection, every benchmark game and every move's
search. Each search runs exactly its `--mcts` iterations with no time limit, so
the same seed and settings give the same weights move for move, on any number
of workers.

## Limitations

- **No learning**: The bot doesn't learn from past games. Each game starts fresh.
- **Text/number inputs**: The bot can't handle actions that require text input, or a number input without `min`, `max` and `integer: true` (it can only choose from discrete options). A bounded whole-number input of at most 10,000 values is listed like a choice (#689).
- **Determinism**: The bot has its own random source, separate from the game's. A fixed game seed does not fix it. Pass `createBot`'s `reproducible: { seed }` (or `{ seed, timeout: Infinity }` to `MCTSBot`) for a deterministic search. Without a seed, the bot starts from a fresh random seed every time. A parallel bot (`parallel > 1`, as in `hard`) follows the same rule for each sub-search: seeded, their seeds derive from the bot's seed; unseeded, each gets a fresh random seed.

## Hidden information: enumeration and simulation are not the same thing

A bot searches its OWN seat's information state. `MCTSBot` rebuilds its sandbox
from that seat's redacted view, which is what stops the search from reading
hidden state — and it means the sandbox does not hold what the redaction removed.

Those two halves compose differently:

- **Enumeration** works for the bot's own seat: its view carries its own options,
  so the bot offers exactly its legal moves. For OTHER seats it works only as far
  as public information goes. The search plays every seat the flow is awaiting —
  under a simultaneous step that is the whole table, and one ply into any
  per-turn game — and those seats' withheld attributes have no value in the
  sandbox. An action whose `condition`, `choices`, `disabled` or `validate` reads
  one contributes no move for that seat (a dev warning names the action and the
  attribute); asking `element.isAttributeRedacted(key)` first is how a rule
  answers from what the searcher can actually see. See
  [Attribute Visibility](./core-concepts.md#attribute-visibility).
- **Simulation** often does not. A move's `execute()` frequently resolves against
  state the seat cannot see — a shared map, an opponent's hand — and inside the
  sandbox that state is simply not there.
- **Scoring is not enumeration.** `objectives`, `threatResponseMoves` and
  `uctConstant` are handed the redacted sandbox as well, and an unguarded read
  there is NOT dropped quietly the way a move is: it fails the search, loudly and
  on purpose. An objective that scores a fact the seat was never told is not a
  weaker heuristic, it is a wrong one, and returning a neutral score for it would
  hide that for the whole session. Ask `isAttributeRedacted` and score what the
  seat can see:

```typescript
function nearBooks(hand: Hand): number {
  const counts = new Map<string, number>();
  for (const card of hand.all(Card)) {
    if (card.isAttributeRedacted('rank')) continue;  // an opponent's hand, in the sandbox
    counts.set(card.rank, (counts.get(card.rank) ?? 0) + 1);
  }
  return [...counts.values()].filter((n) => n === 3).length;
}
```

When a move is legal to offer but cannot be resolved, say so:

```typescript
// NotSimulableError comes from 'boardsmith'

Action.create('travel')
  .chooseFrom('direction', { choices: (ctx) => ctx.player.here.exits })
  .execute((args, ctx) => {
    if (ctx.game.mapSeed === undefined) {
      throw new NotSimulableError('travel resolves against the map, which this seat cannot see');
    }
    // ... resolve for real
  });
```

The bot drops that move from its search and moves on. Nothing is logged, and no
hidden value is invented.

The two things to reach for instead are both worse, and the engine will not stop
you doing either:

- **Letting `execute()` throw an ordinary error** logs a stack on every rollout —
  measured at 198 MB in 15 seconds on one game — while the search quietly
  collapses to whatever moves happen not to touch hidden state.
- **Fabricating the missing state** so `execute()` succeeds makes the bot search
  a world that does not exist. It is the same mistake as deriving `choices` from
  state the caller cannot see, one layer later: the answer is no move, not a guess.

A skipped move that changed the game before it failed costs the whole search
step it was made in: the step is thrown away, unscored. That is what happens
when a game's flow reads a card this seat cannot see after a move, as
Cribbage's starter cut and Seven's discard reveal did (#669), and with no
sampler nearly every step of such a search is thrown away. In development mode
the bot warns, once per move, when at least half of its search steps were
thrown away; a bot that splits its move into sub-searches (`parallel`) adds
their steps up. The warning gives the count, quotes the first failure (usually
a hidden read, "... is not known here"), says when no move at the root could be
played through and the move was chosen at random, and points here. It changes nothing about which move is
chosen, and production searches never warn. The bench's "scored" columns show
the same count (see "Measuring bot speed").

A move the game refuses cleanly, changing nothing (an `execute` that returns
`success: false`), is not thrown away, so it never counts toward that warning.
When the game refused every move the bot tried at the root that way, the bot
chose its move at random, and in development mode it warns once per move with
the first refusal and how to fix it: move the rule that refuses into the
action's `validate` or its choices, so the move is never offered (#874).

A bot that skips its unresolvable moves plays worse than one that could resolve
them. Making it play WELL in a hidden-information game needs determinization,
which is the next section.

## Determinization: searching hidden state instead of skipping it

A skipping bot plays the boring half of its options well and never considers the
rest. Determinization is the other answer: sample a *hypothesis* consistent with
what the seat can actually see, search inside that, and repeat, so the bot
chooses against the distribution of worlds it might be in.

Declare a sampler and the search becomes information-set MCTS:

```typescript
export const botStrategy: BotStrategy = {
  determinize: (sandbox, seat, rng) => {
    for (const rival of sandbox.players) {
      if (rival.seat === seat) continue;
      if (!rival.isAttributeRedacted('carrying')) continue;   // ask first
      // Sample from the worlds this seat's own view still allows.
      const possible = unseenGoods(sandbox, seat);
      rival.carrying = possible[Math.floor(rng() * possible.length)];
    }
  },
};
```

### The one rule

> A sampler may write ONLY attributes the sandbox was never told.

Everything the seat legitimately knows must survive the sample unchanged, and
removing an element the seat can see, or moving it to another container, is the
same violation. The engine checks this on every sample and throws
`DeterminizationError`, naming the element and the attribute or containers,
when a sampler breaks it.

That check is the feature, not a guard rail bolted onto it. Fabricating hidden
state is what `NotSimulableError` exists to prevent; determinization is
fabrication done deliberately and with a stated constraint, so a sampler that
quietly rewrites something the seat can see is the original defect back again
with the game's blessing, and it fails as loudly as any other engine invariant.

The sandbox handed to a sampler is the seat's REDACTED clone, never the
authoritative game, so a sampler physically cannot read the truth it is
guessing. Reading a withheld attribute without asking
`element.isAttributeRedacted(key)` first throws, and the throw is reported
against the sampler rather than swallowed.

### What declaring it changes

- **A world per playout, not per move.** The sampler runs once per MCTS
  iteration. Sampling once per move would be a single guess wearing
  determinization's clothes: the tree's statistics would describe that one
  hypothesis rather than the seat's uncertainty.
- **One tree across every sample.** Nodes are keyed by the acting seat's move
  history, not by concrete state, so the tree survives re-sampling. A move's
  value ends up averaged over the worlds it was searched in.
- **Whose turn it is is per world.** The same move can keep the turn in one
  sample and pass it in another (a Go Fish ask that finds the rank, or does
  not). The search reads who is to move from the world it is in, never from
  the world a node was first grown in, and stops descending at a node whose
  seat to move differs, so it never makes or grows a move for a seat that is
  not to move (#421).
- **Legality is per world.** A move one sample makes legal and another does not
  is selected only in the samples that offer it, and its exploration term
  divides by how often it was ON OFFER rather than by parent visits — otherwise
  a move only rare worlds allow is starved forever.
- **The root searches the union.** Root moves accumulate across samples instead
  of being capped to one world's list. A forced `threatResponseMoves` block
  still wins: the game said MUST. Each world is asked whether it takes each
  forced move, with the same gates enumeration applies, rather than finding it
  in that world's sampled move list, so a forced move is searched in every world
  that allows it, however many moves its action has (#1391).
- **A seat's only move costs no search.** When the real game offers the seat
  exactly one move, and the sampled world offers that same one, the bot plays
  it without searching. It asks the real game, not a sample, because one world
  offering a single move says nothing about the others, while the real game's
  list is what the seat's own action panel shows it (#1930). It counts the real
  game's moves before `candidateMoves`, which runs only on the seat's own copy,
  so a hook that narrows several legal moves to one still gets a search.
- **Costs nothing when absent.** No sampler means no sampling, no per-world
  refresh, and the classic UCT term unchanged. Games without hidden state pay
  for none of this.

### What a sampler may fill in

Every kind of hidden state the engine marks unknown on restore, which is all
three of them, and `element.isAttributeRedacted(key)` is how a sampler finds
each one:

- **Withheld attributes** on a visible element (`static visibleAttributes`).
- **Hidden ELEMENTS** (`showOnlyTo` / `hideFrom`, or any child of a hidden,
  count-only or owner-only zone, unless its own visibility shows it to that
  seat). A face-down card is a placeholder holding no
  game attributes at all, so a sampler supposes its rank and suit the same way
  it supposes any other withheld value. What the placeholder genuinely carries
  (its type, its face-down artwork and the other attributes it was told, and
  which container it sits in) is information the seat holds, and the contract
  still refuses a sampler that rewrites it. For a face-down card on an open
  table (`showOnlyTo` / `hideFrom`), which keeps its real id, that means it
  must stay where it is. The children of a hidden zone instead reach the seat
  as anonymous placeholders under the seat's own negative placeholder ids
  (#715), and the search game holds those numbers as their ids, so a bot's move
  names a hidden card exactly as its player's board does. What the contract
  holds a sampler to is how many of each look each container has, not which
  one is where: a sampler
  may swap them between containers, as long as each container ends up holding
  as many of each class and back (each set of known attributes) as it did
  (#871). The order of a container's children is not checked, so shuffling or
  reordering is always allowed.
- **Game ROOT fields** withheld by `static visibleAttributes` on the `Game`
  subclass, for the shared secret that belongs to no element: a map seed, a
  hidden objective deck order.

A hidden element's own `seat`, `color` or `status` is withheld like any other
attribute: only a player's are engine-owned, so in a search copy reading one on
a hidden piece throws `RedactedAttributeError` (#1434). A game whose bot or
rules read such attributes, for example to find a piece by its owner with
`game.first(Piece, p => p.seat === seat)`, must fill them in its `determinize`
sampler, or look owners up through something always visible, such as the
container the piece sits in.

```typescript
determinize: (sandbox, seat, rng) => {
  const game = sandbox as MyGame;
  const unseen = /* every card this seat has not seen, from public counts */;
  for (const player of game.players) {
    if (player.seat === seat) continue;
    for (const card of game.handOf(player).all(Card)) {
      if (!card.isAttributeRedacted('rank')) continue;  // the seat saw this one
      const drawn = unseen.splice(Math.floor(rng() * unseen.length), 1)[0];
      card.rank = drawn.rank;
      card.suit = drawn.suit;
    }
  }
}
```

Go Fish ships one: `goFishDeterminize` in `~/BoardSmithGames/go-fish/src/rules/bot.ts`,
with `tests/determinize.test.ts` beside it. Two things it learned the hard way are
worth knowing before you write your own.

**A concealed container may not arrive at all.** `contentsHidden()` hides a zone's
SIZE as well as its contents, so the pond does not reach the sandbox as a stack of
unknown cards -- it reaches it EMPTY. A search over that world believes the draw
pile is exhausted and never plays the branch that decides most of the game. Go
Fish's sampler puts the pond back, which is a supposition rather than an invention
only because the size is derivable: 52 cards, each in a hand, a book, or the pond.
Check what your hidden zones actually restore as before assuming the placeholders
are there to fill in.

**Fail loudly when no legal world exists.** The sampler throws, by name, on a
half-revealed card and on a deck that does not add up. Both are states where the
only alternative is to guess, and a guessed world is scored as if it were real.

### Testing your sampler

`searchCopyForSeat` is exported from `boardsmith/bot` so a game can run its own
sampler on the copy the search runs it on, without standing up an `MCTSBot`:

```typescript
// searchCopyForSeat comes from 'boardsmith/bot'

// Refused by name if the sampler writes anything this seat can see.
const sandbox = searchCopyForSeat(game, 1, 'test-seed', { determinize: myDeterminize, rng: () => 0.5 });
```

It builds the copy exactly as the bot does: seat 1's view of `game`, read as the
seat was shown it, with the game's turn and element id sequence and a random
state seeded from `'test-seed'`. Then it runs the sampler, through the same
consistency check the search runs, and last the elements' `afterRestore` hooks,
so the hooks see the world the sampler drew. Leave out the last argument for the
copy before any sampling, with what the seat was not told still redacted.

### What the check costs

The consistency check walks the element tree twice per sample (once before the
sampler runs, once after) and the sampler runs once per MCTS iteration, so the
cost is linear in tree size and in `iterations`. Measured on this machine, with a
no-op sampler, per sample:

| Elements | Per sample | 300 iterations |
| --- | --- | --- |
| 100 | 0.23 ms | 0.07 s |
| 1,000 | 1.36 ms | 0.41 s |
| 5,000 | 8.66 ms | 2.6 s |
| 20,000 | 35.2 ms | 10.5 s |

About 1.8 microseconds per element per sample. At card-game scale (Go Fish's tree
is ~75 elements) it disappears into the search. Past roughly 2,000 elements it
becomes the dominant cost of the search rather than a tax on it -- at 5,000 the
checking alone exceeds the default 2-second timeout, so the search runs far fewer
iterations than `iterations` asks for. A game with a large tree and a determinize
hook should measure its real iteration count rather than assume it got the budget
it configured.

## API Reference

### createBot()

```typescript
function createBot<G extends Game>(
  game: G,
  GameClass: new (options: GameOptions) => G,
  gameType: string,
  playerIndex: number,
  difficulty?: DifficultyLevel | number,
  botStrategy?: BotStrategy,
  reproducible?: { seed: string }
): MCTSBot<G>
```

Pass `reproducible: { seed }` when the same position must always give the same
move (tests, tactical fixtures, benchmarks). It seeds the bot's own random
source and turns off the wall-clock `timeout`, so the search runs exactly the
difficulty's `iterations`.

### MCTSBot.play()

```typescript
async play(): Promise<BotMove>
```

Returns the best move found after running MCTS iterations.

### parseBotLevel()

```typescript
function parseBotLevel(level: string): DifficultyLevel | number
```

Parse a bot level string (e.g., from CLI arguments): a preset name or an iteration count up to 100,000. Anything else is refused.

## Related Documentation

- [Core Concepts](./core-concepts.md) - Understanding game state
- [Actions & Flow](./actions-and-flow.md) - How actions work
- [Game Examples](./game-examples.md) - Games with bot implementations
