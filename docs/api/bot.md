# boardsmith/bot

> MCTS-based bot opponents for board games.

## When to Use

Import from `boardsmith/bot` when adding bot opponents to your game. This package provides a Monte Carlo Tree Search (MCTS) bot that can play any BoardSmith game with configurable difficulty levels.

For the conceptual guide — how to write objectives, tune difficulty, and debug a bot that plays badly — see [Bot System](../bot-system.md). This page is the API surface only.

## Usage

<!-- typecheck: game src/imports.ts -->
```typescript
import { createBot, MCTSBot, parseBotLevel, DIFFICULTY_PRESETS } from 'boardsmith/bot';
```

## Exports

### Factory Functions

- `createBot()` - Create an MCTS bot for a game
- `parseBotLevel()` - Parse difficulty from string (for CLI)
- `searchCopyForSeat()` - The copy the bot searches for one seat, sampled the way the bot samples it, for testing a `determinize` sampler (see [Testing your sampler](../bot-system.md#testing-your-sampler))

### Classes

- `MCTSBot` - MCTS-based game bot

### Configuration

- `DIFFICULTY_PRESETS` - Preset difficulty configurations
- `DEFAULT_CONFIG` - Default bot configuration

### Types

- `BotConfig` - Bot configuration options
- `BotMove` - Bot move result (`{ action, args }`)
- `BotMoveStats` - Per-candidate search stats from `playWithStats()`
- `BotStrategy` - bot hooks attached to a game definition
- `Objective` - A single weighted evaluation term
- `ThreatResponse` - Threat response result
- `DifficultyLevel` - Difficulty preset names (`'easy' | 'medium' | 'hard'`)
- `WorldSample` - A sampler and its random source, for `searchCopyForSeat()`

## Examples

The examples construct `CheckersGame`, a game class like this one. A real game also registers its elements, actions and flow; [Getting Started](../getting-started.md) builds one.

<!-- typecheck: game src/game.ts -->
```typescript
import { Game } from 'boardsmith';

export class CheckersGame extends Game<CheckersGame> {}
```

### Basic Bot Opponent

<!-- typecheck: game src/opponent.ts -->
```typescript
import { createBot } from 'boardsmith/bot';
import { CheckersGame } from './game.js';

const game = new CheckersGame({
  playerCount: 2,
  playerNames: ['Human', 'bot'],
});

// Create a bot for seat 2 (seats are 1-indexed), medium difficulty
const bot = createBot(
  game,
  CheckersGame,
  'checkers',
  2,          // seat this bot plays
  'medium',
);

const move = await bot.play();   // BotMove, or null when the seat has nothing it can search
if (move) console.log(`bot plays: ${move.action}`, move.args);
```

`play()` returns a `BotMove` (`{ action: string; args: Record<string, unknown> }`), or `null` when the bot's own view of the game offers it nothing to search; `bot.lastStallReason` then says why. Feed a move back through your normal action path (`session.performAction(move.action, seat, move.args)`); the bot does not mutate the live game.

### Difficulty Levels

<!-- typecheck: game src/difficulty.ts -->
```typescript
import { createBot, DIFFICULTY_PRESETS, DEFAULT_CONFIG } from 'boardsmith/bot';
import { CheckersGame } from './game.js';

const game = new CheckersGame({ playerCount: 2 });
const GameClass = CheckersGame;

const easyBot = createBot(game, GameClass, 'game', 2, 'easy');
const hardBot = createBot(game, GameClass, 'game', 2, 'hard');

// A number is taken as an explicit iteration ceiling; every other knob
// falls back to DEFAULT_CONFIG (note: NOT to the medium preset).
const customBot = createBot(game, GameClass, 'game', 2, 5000);

console.log(DIFFICULTY_PRESETS);
// {
//   easy:   { iterations: 100, playoutDepth: 2, timeout: 1000 },
//   medium: { iterations: 300, playoutDepth: 3, timeout: 1500 },
//   hard:   { iterations: 500, playoutDepth: 4, timeout: 2000, parallel: 2 },
// }

console.log(DEFAULT_CONFIG);
// { iterations: 300, playoutDepth: 3, async: true, timeout: 2000 }
```

**`timeout` overrides `iterations`.** It is a wall-clock responsiveness failsafe: when it fires the search returns the best move found so far, so a slow game silently runs far fewer iterations than requested. Pass `timeout: Infinity` when you want the run bounded only by `iterations` — and note that `seed` alone does **not** make a search reproducible for exactly this reason. Deterministic search needs `{ seed, timeout: Infinity }`, which is what `createBot`'s last argument sets:

```typescript
// Same position, same move, every time. Runs all 300 iterations however long they take.
const fixtureBot = createBot(game, GameClass, 'game', 2, 'medium', undefined, { seed: 'fixture-7' });
```

The game's seed does not seed the bot: the bot has its own random source.

### Bot Configuration

`BotStrategy` is a set of optional hooks, all of them functions. Attach it to your game definition (or pass it as `createBot`'s last argument).

<!-- typecheck: game src/strategy.ts -->
```typescript
import { Piece, Space } from 'boardsmith';
import { createBot, type BotStrategy, type Objective } from 'boardsmith/bot';
import { CheckersGame } from './game.js';

const botSeatConfig: BotStrategy = {
  // A FUNCTION returning a keyed record — not an array. It is called during
  // playouts, so it can depend on the current position.
  objectives: (game, playerIndex): Record<string, Objective> => ({
    controlCenter: {
      // Return 0..1: how well the objective is achieved right now.
      checker: (g, seat) =>
        (g.first(Space, 'center')?.all(Piece).filter((piece) => piece.player?.seat === seat).length ?? 0) / 4,
      // Positive = good for the player, negative = bad.
      weight: 0.3,
    },
    pieceAdvantage: {
      checker: (g, seat) => {
        const mine = g.all(Piece).filter((piece) => piece.player?.seat === seat).length;
        const theirs = g.all(Piece).length - mine;
        return Math.max(0, (mine - theirs) / 12);
      },
      weight: 0.5,
    },
  }),
};

const game = new CheckersGame({ playerCount: 2 });
export const bot = createBot(game, CheckersGame, 'checkers', 2, 'hard', botSeatConfig);
```

Each `Objective` is `{ checker, weight }`. The key is the objective's name; there is no `name`/`description`/`feature` field.

The remaining hooks, all optional:

| Hook | Signature | Purpose |
|---|---|---|
| `objectives` | `(game, playerIndex) => Record<string, Objective>` | Partial-credit position evaluation during playouts |
| `sharedObjectives` | `boolean` | `true` when every seat shares the bot's objective score (a cooperative game). Otherwise a playout cut off before the end scores any other seat as the opposite of the bot |
| `threatResponseMoves` | `(game, playerIndex, availableMoves) => ThreatResponse` | Force or prioritize defensive moves. `{ moves, urgent }` — `urgent: true` restricts the search to `moves` |
| `playoutPolicy` | `(game, playerIndex, availableMoves, rng) => BotMove` | Replace random playout move selection with game-specific heuristics. Use `rng` — weighted-random, not deterministic |
| `moveOrdering` | `(game, playerIndex, moves) => BotMove[]` | Soft ordering: explore promising moves first. All moves are still explored; leave moves out with `candidateMoves` |
| `candidateMoves` | `(game, seat, listMoves) => BotMove[]` | The moves the search considers for `seat` at the root, in the tree and in playouts. Filter `listMoves()`, return the game's own list, or list all but some actions with `listMoves({ except: [...] })` and add their moves yourself; an empty list says the seat waits |
| `hintTargetFromMove` | `(move) => ElementRef \| undefined` | Anchor hint/heatmap overlays when the game's destination arg is non-standard |
| `uctConstant` | `(game, playerIndex) => number` | Dynamic exploration constant, evaluated once per move selection |

### Parsing CLI Arguments

<!-- typecheck: game src/level.ts -->
```typescript
import { parseBotLevel } from 'boardsmith/bot';

parseBotLevel('easy');    // 'easy'
parseBotLevel('medium');  // 'medium'
parseBotLevel('hard');    // 'hard'
parseBotLevel('1000');    // 1000 (custom iteration ceiling, at most MAX_BOT_ITERATIONS: 100000)
parseBotLevel('200000');  // throws: Bot level 200000 asks for more search iterations than the most a bot runs, 100000. ...
parseBotLevel('invalid'); // throws: Unknown bot level "invalid". Use one of: easy, medium, hard, or a positive iteration count such as 750.
```

### Using MCTSBot Directly

`createBot` is a thin wrapper that resolves a difficulty into a `Partial<BotConfig>`. Construct `MCTSBot` yourself when you want to set knobs a preset does not cover.

<!-- typecheck: game src/mcts.ts -->
```typescript
import { MCTSBot } from 'boardsmith/bot';
import { CheckersGame } from './game.js';

const game = new CheckersGame({ playerCount: 2 });
const bot = new MCTSBot(
  game,
  CheckersGame,
  'checkers',
  2,              // seat
  {
    iterations: 1000,
    timeout: Infinity,   // bound by iterations only
    seed: 'fixture-7',   // reproducible together with timeout: Infinity
    useRAVE: true,
    usePNS: true,
  },
);

const move = await bot.play();
```

`BotConfig` in full: `iterations`, `playoutDepth`, `seed`, `async`, `timeout`, `parallel`, `useRAVE`, `usePNS`, `debug`. See `src/bot/types.ts` for per-field defaults and semantics.

### Search Statistics (hints and heatmaps)

`playWithStats()` returns the chosen move plus per-candidate stats — the data behind hint arrows and move heatmaps.

```typescript
const { move, stats } = await bot.playWithStats();

for (const { move: candidate, visits, value } of stats) {
  // visits: how often the search explored this child — proportional to confidence
  // value:  normalized win-rate in [0, 1]
  console.log(candidate.action, visits, value.toFixed(2));
}
```

`playWithStats()` always runs a single-mode search, even when `parallel > 1` — parallel ensembles aggregate by vote and lose per-child stats. An ensemble plays the move most sub-searches chose; a split vote goes to the move the sub-searches visited most in total, and a tie there to a pick from the bot's own seeded random source, so every sub-search counts.

## How MCTS Works

The bot uses Monte Carlo Tree Search to evaluate moves:

1. **Selection** - Traverse the game tree using UCB1 to balance exploration/exploitation
2. **Expansion** - Add new game states to the tree
3. **Simulation** - Play out `playoutDepth` moves, then score the position with your `objectives`
4. **Backpropagation** - Update statistics back up the tree

The bot automatically handles:

- All valid moves for the current player
- Multi-step actions with selections
- Simultaneous steps (each co-decider enumerates against a frozen baseline)
- Undo-based state rollback instead of full snapshot restoration

## See Also

- [Bot System Guide](../bot-system.md) - Detailed bot system documentation
- [Tuning objective weights](../bot-system.md#tuning-objective-weights) - Evolve the weights with `boardsmith evolve-bot-weights`
- [boardsmith/session](./session.md) - Bot seats on the session host
