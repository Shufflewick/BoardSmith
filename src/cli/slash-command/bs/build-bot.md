---
name: bs-build-bot
description: Generate a complete bot opponent for a BoardSmith game project. Use as a late sketch chunk after game-end/scoring exists (MCTS needs terminal states); also usable earlier for --bot solo-playtest seat-fill.
---

# BoardSmith bot Generation Instructions

You are helping the user generate custom bot evaluation functions for their BoardSmith game. Your goal is to create a complete bot implementation with the five core hooks and every situational hook the game calls for, modeled on production-quality patterns.

## How to Talk to the Designer

Everything the designer reads follows `${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`. In short:
lead with what they need to do, or say plainly that there's nothing; describe the opponent in terms
of how it plays ("it now prefers holding the centre and won't trade pieces when behind"), not in
terms of hooks, weights, search, or heuristics; keep internal ids, file paths, and step names out
of the body; never narrate bookkeeping. Benchmark numbers are worth reporting only as what they
tell the designer about difficulty.

## Model Routing

Which role does each piece of work, when review may start, and what happens when a step fails:
`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.
In the designer's session nothing is written by hand: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"The Designer's Session Writes No File".

Under `/bs-build-game` this skill is dispatched as the `judgement` role's agent for the
bot-opponent chunk, whose slug is the work package, and it ends with the same verify and review
gates as any chunk.

## When to Run This (Late Sketch Chunk)

Never for a real-time game (`boardsmith.json` `backend` is `"realtime"`): it has no actions for a
bot to choose between, and `realtime.md` "Bot" says it gets none. Stop and say so.

`/bs-build-bot` is normally invoked as a **late** sketch chunk in a `/bs-ingest-rules` +
`/bs-build-chunk` project — after the game-end/scoring/winner-determination chunk is built and
verified, since MCTS needs real terminal states (win/loss/score) to evaluate against; generating
bot hooks before scoring exists produces objectives with nothing to optimize toward. It can also
be run earlier, standalone, to fill a bot seat for solo `--bot` playtesting during development —
that use does not require the full sketch/chunk state to exist at all, only a compiling
BoardSmith game project.

Under a `/bs-build-game` run this skill is not typed by the designer at all: the run dispatches it
as the bot-opponent chunk's pipeline (`${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/chunk-dispatch.md`).

## Typed by the Designer

The designer's session writes no file (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "The
Designer's Session Writes No File"), and Phases 5-8 write the bot. So when the designer typed
`/bs-build-bot`, this session runs Phase 1's checks and asks the designer what this file asks them
(Phase 1's existing-`bot.ts` question, Phases 3 and 4, and Phase 8's games against the bot), and
dispatches the writing to the `judgement` role's agent in orchestrated mode: the generation and
validation of Phases 5 to 7, and each fix Phase 8's games call for. Its brief is
`orchestrate/chunk-dispatch.md`'s, with the resolved absolute path of this file and the designer's
answers quoted verbatim; the work package is the sketch's bot-opponent chunk's slug, or
`build-bot` when the sketch has none. Relay each return's `designerSummary`.

## Orchestrated Mode (dispatched, not typed)

A brief that says **"You are running in orchestrated mode"** means there is no designer on the other
end of this context, and the rules of that mode are absolute: **never ask a question, never wait for
approval, and never assume approval was given.** Anything that would be put to the designer —
a difficulty choice, a question about how the opponent should play, an approval of the generated
opponent — stops the work and comes back in the report's `gate`/`questions` fields instead
(`orchestrate/chunk-dispatch.md` "The Return Shape"). Build what the brief's answered-questions
digest already settles, then return; the orchestrator asks, records the answer in the game's
question ledger, and re-dispatches with it. Final message = the report, nothing else.

## The Bot Hooks

These are all of `BotStrategy`'s hooks. Each is optional. Every bot gets the five core hooks:

1. **`objectives`** - Position evaluation (gradient scores 0.0-1.0)
2. **`threatResponseMoves`** - Defensive/blocking moves with urgency flag
3. **`playoutPolicy`** - Smart move selection during MCTS playouts
4. **`moveOrdering`** - Prioritize promising moves for exploration
5. **`uctConstant`** - Dynamic exploration tuning by game phase

Add a situational hook when the game calls for it:

- **`candidateMoves`** - Decides which moves the search considers for a seat: at the root, in every tree node and in every playout. The other hooks see only what it returns. Add it when some legal moves are never worth searching, or when an action has a large or open-ended set of args that the search should not list in full: list the rest with `listMoves({ except: ['thatAction'] })` and add a few of that action's moves yourself. It is the only hook that leaves a move out everywhere the search lists moves; `threatResponseMoves` with `urgent: true` narrows only the root, and `moveOrdering` only reorders.
- **`determinize`** - Samples a world consistent with what the seat can see. Add it when the game has hidden information (hands, face-down cards, deck order); follow `node_modules/boardsmith/docs/bot-system.md` "Determinization: searching hidden state instead of skipping it".
- **`sharedObjectives`** - Set to `true` to say every seat shares the bot's objective score. Set it when the game is cooperative (`"cooperative": true` in `boardsmith.json`); without it a playout cut off before the end scores every other seat as the opposite of the bot, so the bot expects its teammates to work against the party.
- **`levels`** - Sets the search size (`iterations`, `playoutDepth`, `timeout`, `parallel`) for each difficulty level in place of the presets. Hard splits its iterations across 2 searches unless the level sets `parallel: 1`. Add it when a common position offers many moves, so the presets' iterations give each move only a few visits; raise `timeout` with `iterations`, or the clock cuts the larger search short.
- **`hintTargetFromMove`** - Maps a move to the board element a hint highlights. Add it when a move's destination arg is named something other than `to`, `destination`, `target`, `square`, `cell` or `position`.

Reference: The Hex game bot implementation demonstrates the five core hooks with production-quality patterns.

---

## Phase 1: Project Validation

Verify we're in a valid BoardSmith game project:

1. **Check for boardsmith.json**:
   - If missing: "This doesn't appear to be a BoardSmith game project. Run from a directory containing boardsmith.json."

2. **Check for existing bot.ts**:
   - Look in `src/rules/bot.ts` (or `rules/src/bot.ts` for workspace projects)
   - If exists: "A bot.ts already exists. Should I enhance it, or start fresh?"

---

## Phase 2: Read the Rules

**Read the game rules files:**
- `src/rules/elements.ts` - Element classes, properties
- `src/rules/game.ts` - Game class, setup, win conditions
- `src/rules/actions.ts` - Available player actions
- `src/rules/flow.ts` - Turn structure, game phases

---

## Phase 3: Game Type Classification

**CRITICAL**: Identify the game type to determine which patterns apply.

Ask the user: "What type of game is this?"

| Game Type | Examples | Key bot Pattern |
|-----------|----------|----------------|
| **Connection** | Hex, TwixT, Y | Shortest path to goal, blocking opponent's path |
| **Capture** | Chess, Checkers, Go | Material advantage, piece safety, threats |
| **Racing** | Backgammon, Parcheesi | Progress to goal, blocking opponent |
| **Collection** | Go Fish, Rummy | Set completion, blocking opponent's sets |
| **Territory** | Go, Othello | Area control, influence, borders |
| **Mixed** | Many games | Combine relevant patterns |

---

## Phase 4: Targeted Questions by Game Type

Ask game-type-specific questions to design the bot:

### Connection Games
1. "What edges/cells must the player connect to win?"
2. "How do you measure how close a player is to winning?" (usually shortest path)
3. "What makes a move 'blocking'?" (cells on opponent's path)

### Capture Games
1. "What pieces are most valuable?"
2. "How is a piece considered 'safe' vs 'threatened'?"
3. "What constitutes a 'forcing' move?"

### Racing Games
1. "How do you measure progress toward winning?"
2. "Can players block each other? How?"
3. "Are there safe zones or capture mechanics?"

### Collection Games
1. "What are players trying to collect?"
2. "How close is a player to completing a set?"
3. "Can players interfere with each other's collections?"

### Territory Games
1. "How is territory/influence measured?"
2. "What makes a position strong vs weak?"
3. "How do invasions/attacks work?"

---

## Phase 5: Generate the Bot Hooks

Create `bot.ts` with the five core hooks and each situational hook the game calls for, following these patterns:

### File Structure

```typescript
// bot evaluation functions for <GameName>
// Generated by /bs-build-bot

import type { Game } from 'boardsmith';
import type { Objective, BotMove, ThreatResponse } from 'boardsmith/bot';
import type { <GameClass> } from './game.js';
import { <ElementTypes> } from './elements.js';

// === HELPER FUNCTIONS ===
// (pathfinding, connectivity analysis, threat detection, etc.)

// === HOOK 1: OBJECTIVES ===
export function get<GameName>Objectives(
  game: Game,
  playerSeat: number
): Record<string, Objective> { ... }

// === HOOK 2: THREAT RESPONSE ===
export function get<GameName>ThreatResponseMoves(
  game: Game,
  playerSeat: number,
  availableMoves: BotMove[]
): ThreatResponse { ... }

// === HOOK 3: PLAYOUT POLICY ===
export function get<GameName>PlayoutPolicy(
  game: Game,
  playerIndex: number,
  availableMoves: BotMove[],
  rng: () => number
): BotMove { ... }

// === HOOK 4: MOVE ORDERING ===
export function get<GameName>MoveOrdering(
  game: Game,
  playerIndex: number,
  moves: BotMove[]
): BotMove[] { ... }

// === HOOK 5: UCT CONSTANT ===
export function get<GameName>UctConstant(
  game: Game,
  playerIndex: number
): number { ... }

// === SITUATIONAL: CANDIDATE MOVES (only when the game calls for it) ===
export function get<GameName>CandidateMoves(
  game: Game,
  seat: number,
  listMoves: (options?: { except?: readonly string[] }) => BotMove[]
): BotMove[] { ... }
```

---

## Pattern Reference: Gradient Objectives

**CRITICAL**: Objectives return 0.0-1.0 gradients, NOT boolean true/false.

```typescript
// BAD - binary evaluation
'has-advantage': {
  checker: () => myScore > theirScore,  // Returns true/false
  weight: 5,
}

// GOOD - gradient evaluation
'score-advantage': {
  checker: () => {
    const diff = myScore - theirScore;
    const maxDiff = 10;  // Reasonable max advantage
    // Return 0.0 (max disadvantage) to 1.0 (max advantage)
    return Math.max(0, Math.min(1, (diff + maxDiff) / (2 * maxDiff)));
  },
  weight: 5,
}
```

**Handle infinity/edge cases:**
```typescript
'path-distance-advantage': {
  checker: () => {
    const myPath = computeShortestPath(game, playerSeat);
    const theirPath = computeShortestPath(game, opponentPosition);
    // Handle blocked paths
    if (myPath === Infinity && theirPath === Infinity) return 0.5;
    if (myPath === Infinity) return 0.0;
    if (theirPath === Infinity) return 1.0;
    // Gradient based on relative paths
    const advantage = theirPath - myPath;
    const maxAdvantage = boardSize;
    return Math.max(0, Math.min(1, (advantage + maxAdvantage) / (2 * maxAdvantage)));
  },
  weight: 10,
}
```

**Near-win detection with threshold:**
```typescript
'near-win-within-2': {
  checker: () => {
    const pathLength = computeShortestPath(game, playerSeat);
    if (pathLength === Infinity || pathLength > 2) return 0.0;
    return 1 - pathLength / 2;  // 1.0 at 0, 0.5 at 1, 0.0 at 2
  },
  weight: 8,
}
```

**Opponent threat with squared penalty:**
```typescript
'opponent-near-win': {
  checker: () => {
    const opponentPath = computeShortestPath(game, opponentPosition);
    if (opponentPath === Infinity) return 0.0;
    const linear = Math.max(0, 1 - opponentPath / maxPath);
    return linear * linear;  // Squared for steeper penalty when close
  },
  weight: -10,  // Negative weight = avoid this state
}
```

---

## Pattern Reference: Threat Response

**Returns** `{ moves: BotMove[], urgent: boolean }`

- **urgent=true**: MCTS ONLY considers these moves (forced defense)
- **urgent=false**: These moves are prioritized but not forced

```typescript
export function getThreatResponseMoves(
  game: Game,
  playerSeat: number,
  availableMoves: BotMove[]
): ThreatResponse {
  const opponentPosition = 3 - playerSeat;  // 2-player game

  // 1. Analyze opponent's threat level
  const opponentPath = computeShortestPath(game, opponentPosition);

  // 2. If no immediate threat, return empty
  if (opponentPath >= safeThreshold) {
    return { moves: [], urgent: false };
  }

  // 3. Find blocking moves
  const blockingCellIds = findBlockingCells(game, opponentPosition);
  const blockingIdSet = new Set(blockingCellIds);

  const blockingMoves = availableMoves.filter(move => {
    const cellId = move.args.cell as number | undefined;
    return cellId !== undefined && blockingIdSet.has(cellId);
  });

  // 4. Set urgency based on how close opponent is to winning
  const urgent = opponentPath <= 4;  // Adjust threshold per game

  return { moves: blockingMoves, urgent };
}
```

**For connection games, use bidirectional pathfinding to find ALL blocking cells:**

```typescript
// Find cells on ANY shortest path (not just the first one)
function findBlockingCells(game: GameClass, opponentPosition: number): number[] {
  // 1. Run Dijkstra from start edge → get distFromStart
  // 2. Run Dijkstra from goal edge → get distToGoal
  // 3. Find shortest path length
  // 4. Cell is on shortest path if: distFromStart + distToGoal - cellCost == shortestPath
  // 5. Return IDs of all empty cells on any shortest path
}
```

---

## Pattern Reference: Playout Policy

**CRITICAL**: MUST use weighted-random selection with provided `rng()`. NOT deterministic.

```typescript
export function getPlayoutPolicy(
  game: Game,
  playerIndex: number,
  availableMoves: BotMove[],
  rng: () => number  // MUST use this for random selection
): BotMove {
  if (availableMoves.length <= 1) {
    return availableMoves[0] ?? throw new Error('No moves');
  }

  // 1. Score each move based on heuristics
  const scores: number[] = [];
  let maxScore = -Infinity;

  for (const move of availableMoves) {
    let score = 0;

    // Add game-specific scoring:
    // - Connectivity to own pieces (+2 per neighbor)
    // - Center position bonus (+0.5 * distance)
    // - Path advancement (+1)
    // - Blocking potential (+0.5 * distance)

    scores.push(score);
    maxScore = Math.max(maxScore, score);
  }

  // 2. Convert to weights using softmax
  const weights: number[] = [];
  let totalWeight = 0;

  for (const score of scores) {
    const weight = Math.exp(score - maxScore);  // Shift to prevent overflow
    weights.push(weight);
    totalWeight += weight;
  }

  // 3. Weighted-random selection using rng()
  let target = rng() * totalWeight;
  for (let i = 0; i < availableMoves.length; i++) {
    target -= weights[i];
    if (target <= 0) {
      return availableMoves[i];
    }
  }

  return availableMoves[availableMoves.length - 1];  // Fallback
}
```

---

## Pattern Reference: Move Ordering

**Returns moves sorted by exploration priority (best first):**

```typescript
export function getMoveOrdering(
  game: Game,
  playerIndex: number,
  moves: BotMove[]
): BotMove[] {
  if (moves.length <= 1) return moves;

  // Score each move
  const scoredMoves = moves.map(move => {
    let score = 1;  // Base score

    // Game-specific scoring:
    // - Adjacent to opponent's recent move: +10 (contest)
    // - Adjacent to opponent's stones: +5 (block)
    // - Adjacent to own stones: +3 (connect)
    // - In center region: +2 (strategic)

    return { move, score };
  });

  // Sort by score descending
  scoredMoves.sort((a, b) => b.score - a.score);

  return scoredMoves.map(sm => sm.move);
}
```

---

## Pattern Reference: Candidate Moves

**Returns the moves the search considers for `seat`, which is not always the bot's own:**

```typescript
export function getCandidateMoves(
  game: Game,
  seat: number,
  listMoves: (options?: { except?: readonly string[] }) => BotMove[]
): BotMove[] {
  const moves = listMoves();
  // Game-specific: drop moves that are legal but never worth searching
  const useful = moves.filter(move => move.action !== 'movePack');
  return useful.length > 0 ? useful : moves;
}
```

- Return only legal moves, in wire form (element ids). The bot can play any move it is given.
- Return at least one move whenever `listMoves()` returns any, unless the seat should wait: an empty list makes the seat wait.
- For an action with a large or open-ended set of args, list the rest with `listMoves({ except: ['thatAction'] })` and add the game's own short list of sensible moves for that action, which spares its full enumeration.

---

## Pattern Reference: UCT Constant

**Phase-based exploration tuning:**

```typescript
export function getUctConstant(
  game: Game,
  playerIndex: number
): number {
  // Calculate game progress
  const totalCells = game.board.all(Cell).length;
  const filledCells = game.board.all(Cell).filter(c => c.hasPiece()).length;
  const progress = filledCells / totalCells;

  // Phase-based UCT constant
  if (progress < 0.3) {
    return 1.4;  // Early: moderate exploration
  }
  if (progress < 0.6) {
    return Math.sqrt(2);  // Mid: balanced (theoretical optimum)
  }
  return 1.0;  // Late: focused exploitation
}
```

**Alternative: difficulty-based tuning:**
```typescript
// More exploration for easy mode, less for hard mode
const C_BY_DIFFICULTY = {
  easy: 2.0,    // Very exploratory
  medium: 1.41, // Balanced
  hard: 1.0,    // Focused
};
```

---

## Phase 6: Validation

After generating the code:

1. **Write the file**:
   Save to `src/rules/bot.ts`

2. **Verify TypeScript compiles**:
   ```bash
   boardsmith typecheck
   ```
   Fix any errors and re-run.

3. **Suggest testing**:
   ```bash
   boardsmith dev --bot 1
   ```

---

## Phase 7: Measure Strength

Run each check and iterate on the hooks until all of them pass:

```bash
boardsmith bot-strength --bot mcts:easy                      # each level beats random
boardsmith bot-strength --bot mcts:medium
boardsmith bot-strength --bot mcts:hard
boardsmith bot-strength --bot mcts:hard --against mcts:easy  # hard beats easy
```

Each exits 1 when the bot is not shown to be stronger at some player count. A
fail with few games can be noise, so play more with `--games` before changing the
hooks. A bot that still fails needs better objectives or a better playout policy,
or, in a game with hidden information, a `determinize` sampler: without one, the
search drops every move that touches what the seat cannot see. A count where
every seat wins every game (a score-attack solo) is measured by the game's
`finalScore` metric, so a game without one says to declare it in
`gameDefinition.metrics`, never to change who wins. When the game has no score to
declare, that check says the comparison has no room to show a difference (most
often `--against mcts:easy` in a cooperative game both levels always win): record
its output as it is, since no hook change can pass it, and do not change the
hooks for it. Put the passing commands' output, and any such recorded result, in
the report.

---

## Phase 8: Human Exploit Testing

**CRITICAL**: bot vs bot benchmarks miss obvious human exploits.

**Manual testing checklist:**
- [ ] Play 3-5 games against the bot
- [ ] Try simple, obvious strategies (straight lines, direct attacks)
- [ ] bot blocks obvious winning threats
- [ ] bot doesn't make random-looking moves late game
- [ ] bot responds to central/key position control

**If testing reveals exploits:**
1. Add/improve `threatResponseMoves` for blocking
2. Add/improve `playoutPolicy` for strategic selection
3. Add relevant objectives

---

## Game-Type Specific Guidance

### Connection Games (Hex, TwixT, Y)

**Key algorithms needed:**
- Dijkstra's algorithm for shortest path
- Bidirectional search for finding ALL blocking cells
- Flood fill for connected groups

**Key objectives:**
- `path-distance-advantage` (weight: 10) - Primary evaluation
- `near-win-within-N` (weight: 8/5/3) - Escalating near-win detection
- `opponent-near-win` (weight: -10) - Blocking urgency
- `fewer-groups` (weight: 2) - Connectivity preference

**Threat response:**
- Find empty cells on opponent's shortest path(s)
- urgent=true when opponent ≤4 moves from winning

**Playout policy:**
- Prefer moves adjacent to own stones (connectivity)
- Prefer moves closer to center (early game)
- Prefer moves that shorten own path or lengthen opponent's

### Capture Games (Chess, Checkers)

**Key algorithms needed:**
- Attacked/defended piece detection
- Material counting by piece type
- Mobility calculation

**Key objectives:**
- `material-advantage` (weight: 10) - Piece count
- `piece-safety` (weight: 5) - Protected vs hanging pieces
- `mobility-advantage` (weight: 3) - Available moves
- `central-control` (weight: 2) - Strategic positioning

**Threat response:**
- Identify hanging pieces (attacked but not defended)
- urgent=true for immediate capture threats

**Playout policy:**
- Prefer safe moves (not hanging)
- Prefer moves that create threats
- Avoid moves that allow captures

### Racing Games (Backgammon, Parcheesi)

**Key objectives:**
- `distance-to-goal` (weight: 10) - Progress
- `lead-over-opponent` (weight: 5) - Relative progress
- `safe-piece-count` (weight: 3) - Pieces not at risk

**Threat response:**
- Block opponent when they're close to goal
- urgent=true when opponent is 1-2 moves from winning

### Collection Games (Go Fish, Rummy)

**Key objectives:**
- `sets-completed` (weight: 10) - Winning progress
- `near-complete-sets` (weight: 5) - Cards needed
- `opponent-sets-blocked` (weight: 3) - Interference

**Threat response:**
- Block when opponent is one card from completing set
- urgent=true for immediate win threats

### Territory Games (Go, Othello)

**Key objectives:**
- `territory-control` (weight: 10) - Area owned
- `influence` (weight: 5) - Potential territory
- `border-strength` (weight: 3) - Secure boundaries

**Threat response:**
- Respond to invasions
- urgent=true for threats to large groups

---

## Critical Rules

1. **Gradient objectives** - Return 0.0-1.0, not boolean
2. **Handle infinity** - Path calculations can return Infinity
3. **Use rng()** - Playout policy MUST use weighted-random, not deterministic
4. **playerSeat is 1-indexed** - In 2-player games: 1 or 2
5. **Verify imports** - Check element types match actual class names
6. **Run vue-tsc** - Always verify TypeScript compiles (`boardsmith typecheck`, never plain `tsc`)
7. **Measure, then test manually** - `boardsmith bot-strength` must pass, and bot vs bot still misses human exploits
8. **Weight semantics** - Positive = maximize, negative = minimize/avoid

---

## Weight Tuning

After creating the bot, weights can be optimized:

```bash
npx boardsmith evolve-bot-weights --generations 5 --population 20
```

This runs evolutionary optimization on the weights in your bot.ts file, preserving all code structure while tuning weight values for better win rates. It benchmarks the objectives function `gameDefinition.bot.objectives` points at, so the bot must be wired there, and it tunes only weights written as numbers (`weight: 5`). It refuses a bot.ts whose objective ids the objectives function does not return.
