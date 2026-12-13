# boardsmith/testing

> Test utilities for BoardSmith games.

## When to Use

Import from `boardsmith/testing` when writing tests for your game logic. This package provides utilities for creating test games, reading typed observable state, driving random games to completion, running individual actions, and making assertions with actionable failure messages.

## Usage

<!-- typecheck: game src/imports.ts -->
```typescript
import {
  TestGame,
  createTestGame,
  simulateRandomGames,
  assertActionAvailable,
  assertActionFails,
} from 'boardsmith/testing';
```

## Exports

### Test Game Creation

- `TestGame` - Test game wrapper around `GameRunner`; also exposes `getPlayerView()` (typed observable state) and `action()` (returns an `ActionBuilder`). `doAction()` throws an `ActionExecutionError` (with an actionable `debugActionAvailability` trace) on failure — use `tryAction()` for tests that deliberately exercise the failure path.
- `createTestGame()` - Creates a `TestGame`, the one way to make one
- `presetStartOptions(gameDefinition, presetName)` - The options that start a game as `boardsmith dev --preset` starts it, for `createTestGame(GameClass, presetStartOptions(gameDefinition, 'Play as Sheriff'))`: the preset's game options and each seat's player options, colour and bot, as the start op carries them (`playerOptions`, `exclusiveSeats`, `playerIsBot`, `playerConfigs`, `colors`, `colorLabels`), with every other declared game option at its default and a bot level dev's default where the preset gives none. It reads the player options and `colorPalette` from the project's `boardsmith.json`, as dev does, and throws on a preset dev would refuse, one that sets up no seats, and one whose seats the game's `minPlayers` to `maxPlayers` leave out
- `TestGameOptions.scenario` - `{ definition: gameDefinition, name }` starts the test from the game's scenario of that name (`gameDefinition.scenarios`), the one `boardsmith dev`'s lobby lists, built before the flow opens; it throws on a name the game does not declare
- `ActionExecutionError` - Structured error thrown by `doAction()` on failure; carries `actionName`, `playerSeat`, `args`, and the engine `result` for `instanceof` handling in tests
- `createHeadlessSession(definition, tableOptions, botSeats?)` - Runs a `SnapshotSessionHost` in process over `executeOp`, the host every platform runs, for tests, simulations and agents. Like `createTestGame`, it starts the game with every option the project's `boardsmith.json` declares that `tableOptions.options` leaves out, at its default
- `HeadlessSession<G>` - The table `createHeadlessSession` returns
- `HeadlessGameOptions` - `{ playerCount, seed?, playerNames?, options?, teachingDisabled?, tutorial?, fullHistory? }`; `tutorial: true` (or `{ lesson: '<id>' }` for one lesson of a course) creates the table in tutorial mode with the game's bot at every seat but the learner's; `teachingDisabled` locks hints, the heatmap, the demo and the tutorial at both the host and `executeOp`

### Persistent-World Test Harness

- `TestWorld` - `TestGame`'s sibling for a **persistent world** (`backend: "world"`). Constructs and drives a resident world the way a host does, with an in-memory store and a clock you move by hand.
- `createTestWorld()` - Convenience function wrapping `TestWorld.create()`; genesis has run and every seat is on the roster by the time it resolves
- `TEST_WORLD_EPOCH` - The fixed instant a test world starts at, unless you name another

### Running Actions

There is one way to run an action and one way to assert it fails:

- `testGame.doAction()` - Run an action; throws `ActionExecutionError` with the availability trace, flow position and seed if it fails
- `testGame.tryAction()` - Run an action and return the `ActionExecutionResult` without throwing, for a test that branches on the outcome
- `testGame.action()` - Build a multi-step action selection by selection (see `ActionBuilder` below)
- `testGame.metricRecords()` - The metric records the game kept, for a game made with `createTestGame(GameClass, { playerCount, metrics: gameDefinition.metrics })`: its constructor's, its start's and each successful action's, never a failed action's, as the balance simulator keeps them. End-of-game metrics (`finalScore`, `segment`, `sample({ atEnd })`) are read from the game instead
- `assertActionFails()` - Run an action and throw if it *succeeds*; optionally match the error message
- `ActionBuilder` - Fluent builder for multi-step / dependent-selection actions (returned by `TestGame.action()`)

### Random Simulation

- `simulateRandomGames()` - Run many randomized playthroughs for completeness/robustness testing
- `replayRandomGame()` - Replay a single random-simulation run from its recorded seed/moves for debugging

### Assertions

- `assertActionAvailable()` - Assert an action is available to a player; **auto-traces the failure** if not
- `assertActionNotAvailable()` - Assert an action is *not* available to a player

### Debug Utilities

- `toDebugString()` - Render game state (players, element tree) as a human-readable string
- `traceAction()` - Walk an action's condition + selections and report why it is/isn't available
- `logAvailableActions()` - Summarize every registered action's availability for a player
- `diffSnapshots()` - Diff two JSON-serialized snapshots and describe what changed

### Tutorial DSL

- `simulateTutorial()` - Drive a tutorial script through a sequence of expected steps
- `assertTutorialCompletes()` - Assert a tutorial simulation reached its last step

### Types

- `TestGameOptions` - Test game creation options (`playerCount`, `playerNames`, `seed`, `autoStart`, `checkpoints`, `now`, `metrics`, plus any game-specific constructor options). Every game option the project's `boardsmith.json` declares that is left out is passed at its `default`, as every host starts the game (the nearest `boardsmith.json` at or above the directory the tests run in; outside any game project, and outside BoardSmith's own checkout, `createTestGame` refuses to start rather than leave the options out), so a test plays the configuration players get unless it says otherwise. `checkpoints` is the per-action checkpoint retention policy, applied to the runner rather than passed to the game constructor — without it a test always runs under the unbounded default and cannot exercise the policy the game ships (see `docs/state-size.md`). `seed` defaults to a fixed literal (`'test-seed'`) — never `Date.now()`/`Math.random` — so two seedless `createTestGame()` calls are deterministic and reproduce identical shuffles/command history. The resolved seed (fixed default or caller-supplied) is exposed via `testGame.seed` and included in `doAction`/`assertActionAvailable` failure messages so a failing run is one copy-paste from a deterministic repro.
- `SimulateRandomGamesOptions`, `ReplayRandomGameOptions`, `SingleGameResult`, `SimulationResults`, `IsResting` - Random simulation types
- `DebugStringOptions`, `ActionTraceResult`, `ActionTraceDetail` - Debug utility types
- `TutorialScenarioMove`, `SimulateTutorialOptions`, `SimulateTutorialResult` - Tutorial DSL types

## Examples

### Basic Test

The examples test `GoFishGame`, `CheckersGame` and `BattleGame`, game classes like these. A real game also registers its elements, actions and flow; [Getting Started](../getting-started.md) builds one.

<!-- typecheck: game src/game.ts -->
```typescript
import { Game, Hand, Player, type GameOptions } from 'boardsmith';

export class GoFishPlayer extends Player<GoFishGame, GoFishPlayer> {
  hand!: Hand;
}

export class GoFishGame extends Game<GoFishGame, GoFishPlayer> {
  static PlayerClass = GoFishPlayer;

  deckSize = 52;
  score = 0;

  constructor(options: GameOptions) {
    super(options);
    for (const player of this.players) {
      player.hand = this.create(Hand, `hand-${player.seat}`);
      player.hand.player = player;
      player.hand.contentsVisibleToOwner();
    }
  }
}

export class CheckersGame extends Game<CheckersGame> {}

export class BattleGame extends Game<BattleGame> {}
```

<!-- typecheck: game tests/game.test.ts -->
```typescript
import { describe, test } from 'vitest';
import { createTestGame, assertActionAvailable } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

describe('Go Fish', () => {
  test('player can ask for a card', () => {
    const game = createTestGame(GoFishGame, { playerCount: 2 });

    // Seat 1 may ask; if not, the error says why
    assertActionAvailable(game, 1, 'ask');

    // Run the action; throws ActionExecutionError with the trace if it fails
    game.doAction(1, 'ask', {
      target: 2,
      rank: '7',
    });
  });
});
```

Note: player seats throughout `boardsmith/testing` are **1-indexed** (`getPlayer(1)`, `doAction(1, ...)`), matching `Player.seat`.

### Reading Typed Observable State

Don't parse `getSnapshot()` JSON to check game-specific properties in tests. There are two correct read patterns, both on `TestGame`:

<!-- typecheck: game tests/state.ts -->
```typescript
import { createTestGame } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

const testGame = createTestGame(GoFishGame, { playerCount: 2 });

// Pattern 1 — perspective-correct observable state (flow/action assertions).
// getPlayerView() runs the state through the same per-player filtering the
// production UI receives, so hidden info (opponent hands, etc.) is excluded.
const view = testGame.getPlayerView(1);   // PlayerStateView
view.flowState?.availableActions;         // what actions are available to seat 1
view.complete;                            // has the game ended?
view.phase;                               // current game phase name

// Pattern 2 — typed per-game custom properties (domain state).
testGame.game.deckSize;   // typed as your Game subclass property, full IDE autocomplete
testGame.game.score;      // no JSON parsing required
```

`view.state` is an `ElementJSON` tree intended for the UI renderer, not for domain assertions — use `testGame.game.<prop>` for game-specific state instead.

`view.flowState.availableActions` lists only the actions the step offers. A follow-up the seat holds is not in it; read that with `followUpForSeat(testGame.getFlowState(), seat)`, or use `testGame.game.getActionSpace(seat)` or `testGame.getActionSpaceWithChoices(seat)`, which list both.

### Running Individual Actions

<!-- typecheck: game tests/actions.ts -->
```typescript
import { expect } from 'vitest';
import { createTestGame, assertActionFails } from 'boardsmith/testing';
import { CheckersGame } from '../src/game.js';

const testGame = createTestGame(CheckersGame, { playerCount: 2 });

// Throws ActionExecutionError (error, availability trace, flow position, seed) if it fails.
testGame.doAction(1, 'move', { from: 'a3', to: 'b4' });

// Returns the result instead of throwing, for a test that branches on it.
const result = testGame.tryAction(2, 'move', { from: 'c5', to: 'd4' });
expect(result.success).toBe(true);

// Throws if the action *succeeds* unexpectedly; optionally match the error.
assertActionFails(testGame, 2, 'move', { from: 'a3', to: 'b4' }, 'not your turn');
```

### ActionBuilder — Multi-Step / Dependent Selections

For actions with multiple `chooseFrom()` selections — especially where later choices depend on earlier ones — build args step by step instead of guessing valid combinations by hand. `TestGame.action(name, seat)` returns an `ActionBuilder`; `getChoices()` only ever returns **enabled** choices (`disabled === false`), so it's impossible to accidentally select an invalid value.

```typescript
// Action 'categorize': choose a category, then an item whose valid choices
// depend on which category was picked.
const builder = testGame.action('categorize', 1);

const categories = builder.getChoices('category');   // e.g. ['A'] — 'B' is disabled, filtered out
builder.select('category', categories[0]);

const items = builder.getChoices('item');             // choices for category='A', e.g. [10, 20, 30]
builder.select('item', items[0]).execute();            // throws a descriptive error on failure

// Or fully chained:
testGame.action('categorize', 1)
  .select('category', 'A')
  .select('item', 10)
  .execute();

// Inspect accumulated args without executing (e.g. to hand off to doAction directly):
const args = testGame.action('move', 1).select('destination', 'b4').buildArgs();
// { destination: 'b4' }
```

`ActionBuilder` delegates to `game.getSelectionChoices()`, the same engine call the production UI uses to resolve dependent selections — there's no separate evaluation logic to drift out of sync.

### Assertions with Auto-Trace

When `assertActionAvailable()` fails, it doesn't just say an action is unavailable — it calls `game.debugActionAvailability()` and includes *why*: the failing condition and, for each selection, whether it passed and how many choices it had.

<!-- typecheck: game tests/trace.ts -->
```typescript
import { assertActionAvailable, createTestGame } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

const testGame = createTestGame(GoFishGame, { playerCount: 2 });

assertActionAvailable(testGame, 1, 'equipItem');
// Error: Action "equipItem" is not available for player 1.
// Available actions: [pick, pass]
// Why: Selection 'equipment' has no valid choices
// Selections:
//   ✓ 'slot': 1 choices
//   ✗ 'equipment': 0 choices — no unequipped items in inventory
```

`assertActionNotAvailable()` is the inverse — it passes if the seat can't act at all, or the action just isn't in that seat's available list.

### Random Game Simulation

A test that plays whole games is a sim, so its file name ends in `.sim.test.ts`
and it runs only under `boardsmith test --sims`
([Getting started](../getting-started.md#3-run-tests) has the test classes).

<!-- typecheck: game tests/random.sim.test.ts -->
```typescript
import { expect, test } from 'vitest';
import { simulateRandomGames } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

test('game always terminates', async () => {
  const results = await simulateRandomGames(GoFishGame, {
    count: 100,
    playerCounts: [2],
    maxActions: 1000,
  });

  expect(results.completed).toBe(100);
  expect(results.stuck).toBe(0);
  expect(results.errors).toHaveLength(0);

  console.log(`Average game length: ${results.averageActions} actions`);
});
```

The simulator plays only moves a player could make. An action refused by its
`.disabled()` rule or by a tutorial gate is still shown to a player, greyed
out with its reason, but the simulator never submits it. While any seat has an
enabled action, one of those seats moves. When no seat has one, the game stops
as stuck with "no player has an enabled action to take", followed by each
refused action and its reason.

The simulator lets the event loop run after each game, so a run of many games
does not hold its vitest worker: vitest 3 fails the whole run when a worker
cannot answer it for over a minute. A single game still runs without a break.
It keeps the `setImmediate` it found when `boardsmith/testing` loaded, so
`vi.useFakeTimers()` in a test does not stall it; fake timers a setup file
installs before that load do.

A game whose longest or heaviest configuration sits behind a game option needs
`gameOptions`, or the run only ever measures the declared default:

```typescript
const hard = await simulateRandomGames(MyGame, {
  count: 100,
  playerCounts: [4],
  gameOptions: { difficulty: 'hard' },
});
```

The harness supplies `playerCount`, `playerNames`, `seed`, `autoStart`, `now` and `metrics`
itself, so naming one of those in `gameOptions` is an error rather than a
silent override. `replayRandomGame` takes the same `gameOptions` — a seed alone
does not reproduce an option-gated game. From the command line the same thing
is `boardsmith simulate --game-option difficulty=hard`.

#### A game whose ending is not built yet

A game built chunk by chunk has no ending until a later chunk adds one. Its
random games either stop with no move left, which by default counts as
`stuck`, the same as a flow deadlock, or, when a seat can always act, never
stop at all and run to `timeout` or `maxActions`. Declare where the game is
meant to rest with `isResting`. The simulator asks it after every move it
applies, handing it the game as that move left it. It returns the reason the
game rests there, or `false` when the game is not there, and the first reason
it returns stops the game:

```typescript
const results = await simulateRandomGames(MyGame, {
  count: 50,
  playerCounts: [2],
  isResting: (game) =>
    game.players.every((p) => p.supply < CHEAPEST_PACK)
      ? 'every player has spent their supply; check-in ends deployment in a later chunk'
      : false,
});

expect(results.resting).toBe(results.total);
expect(results.stuck).toBe(0);
expect(results.crashed).toBe(0);
```

A game it accepts gets `resting: true` and `restReason` (the string it
returned), and counts toward `results.resting` instead of `results.stuck`,
`results.timedOut` or `results.exceededMaxActions`. Because it sees the game
itself, it is also where a test checks the resting state.

It is asked after every applied move, so the same `isResting` serves a game
whose seats can always act. Where every seat can check in again round after
round, the game never runs out of moves, and the first move that leaves every
seat checked in stops it as resting:

```typescript
const results = await simulateRandomGames(MyGame, {
  count: 50,
  playerCounts: [3],
  isResting: (game) =>
    game.players.every((p) => p.checkedIn)
      ? 'every seat has checked in; battle is built in a later chunk'
      : false,
});

expect(results.resting).toBe(results.total);
expect(results.timedOut).toBe(0);
expect(results.exceededMaxActions).toBe(0);
```

Return a reason only for the state the game is meant to rest in: a reason
returned earlier ends the game there, before the moves after it are played. It
is never asked about a game that has ended or before the first move. A game
that never reaches its rest ends as it would without `isResting`: stuck when no
seat has an enabled action, and a crash, a timeout, too many actions, a
rejected move or a move the simulator cannot build stays a failure. Pass the
same `isResting` to `replayRandomGame` to get the same verdict on a replay.
Remove it once the game can end, so a stop goes back to being `stuck`.

### Debugging Test Failures

<!-- typecheck: game tests/debug.ts -->
```typescript
import { createTestGame, toDebugString, traceAction, logAvailableActions } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

const testGame = createTestGame(GoFishGame, { playerCount: 2 });

// Print current game state
console.log(toDebugString(testGame.game));
// Game: MyGame
// Phase: playing
// Current Player: Player 1 (position 0)
//
// Players:
//   [1] Player 1: score=10, hand(5)
//   [2] Player 2: score=15, hand(4)
//
// Elements:
//   Deck (id=1): 32 children
//   DiscardPile (id=2): 10 children

// Trace why an action fails (game, actionName, player?)
// Delegates to the engine's own availability tracer, so the wording matches
// `game.debugActionAvailability()` exactly.
const trace = traceAction(testGame.game, 'move', testGame.getPlayer(1));
console.log(trace.reason);
// "Selection 'destination' has no valid choices"

// Step-by-step detail behind that verdict
for (const detail of trace.details) {
  console.log(`${detail.step}: ${detail.passed ? '✓' : '✗'} ${detail.info}`);
}
// Condition: ✓ No condition (always available)
// Selection 'destination': ✗ 0 choices available

// Summarize all actions' availability for a player
console.log(logAvailableActions(testGame.game, testGame.getPlayer(1)));
// Available actions for Player 1:
//   ✓ move - Action is available with 3 choices for 'destination'
//   ✗ attack - Selection 'target' has no valid choices
```

### Asserting Hidden Information (VIS)

Don't eyeball a `toJSON()` dump to check whether a card's rank leaked to the
wrong seat — assert it. These utilities are all derived from the same final,
post-`playerView` serialized tree the production UI actually receives
(`game.toJSONForPlayer(seat)`), so a passing assertion means the real wire
bytes are safe, not just that `element.isVisibleTo()` says so.

<!-- typecheck: game tests/visibility.ts -->
```typescript
import { createTestGame, isElementVisible, assertHidden, assertVisible } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

const testGame = createTestGame(GoFishGame, { playerCount: 2 });

const opponentHand = testGame.game.getPlayer(2)!.hand;

// Is a specific element visible to seat 1?
isElementVisible(opponentHand.first()!, 1); // false — opponent's hand is hidden

// Assertion form — throws with the surviving attribute keys on failure
assertHidden(opponentHand.first()!, 1);
assertVisible(testGame.game.getPlayer(1)!.hand.first()!, 1);
```

**`diffPlayerViews(viewA, viewB)`** sorts every node across two seats' final
per-seat trees into `onlyInA` / `onlyInB` / `attributeDiffs` — useful for
asserting "this element is visible to me but not my opponent" without manually
walking both trees:

<!-- typecheck: game tests/diff.ts -->
```typescript
import { createTestGame, diffPlayerViews } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

const testGame = createTestGame(GoFishGame, { playerCount: 2 });

const diff = diffPlayerViews(testGame, 1, 2);
// diff.onlyInA -- elements visible to seat 1 but hidden from seat 2 (e.g. seat 1's own hand)
```

**A world's two seats are diffed the same way, with an `await`:**

```typescript
const diff = await diffPlayerViews(world, 1, 2);
// diff.onlyInB -- rooms seat 2's frame carries that seat 1's does not hold at all
```

Nodes are paired BY ELEMENT IDENTITY, falling back to position only where the
engine anonymized an id (a hidden zone's fungible children, which carry a fresh
synthetic id per serialization). That is what lets the diff say a whole
partition is ABSENT from the other seat's frame — a world's frame is pruned to
what its own `world.view` named, so two seats hold different rooms in the same
place rather than the same room redacted differently (#267). Each pair is then
classified on its `__hidden` flag, which keeps an individually-hidden element
(stable id, hidden for one seat) reported once rather than as a removal plus an
addition.

**`renderAsSeat(subject, seat, options?)` / `assertNoHiddenInfoLeak(subject,
seat, options?)`** go one level deeper than JSON-tree checks: they mount a real
Vue renderer stack in `jsdom` and scan the actual rendered DOM for hidden-info
leaks — the class of bug a JSON-tree assertion can miss entirely (e.g. a
renderer that accidentally prints a hidden card's rank into a tooltip `title`
attribute). Both are `async` because mounting is real Vue component work, not a
synchronous JSON walk.

**A board that fails AFTER it renders fails the assertion** (#267). An async
lifecycle hook, a watcher or a promise started in `setup()` all fail later than
`mount()` returns, and with nothing catching them they reach the process as an
unhandled rejection — which arrives after the assertion has resolved, so vitest
attributes it to nothing and the run stays green. Both functions collect what
the mounted tree raises, give it a turn to arrive, and raise it to the caller
instead. A subject that holds no elements at all is refused for the same reason:
a diff with nothing on one side of it cannot fail.

**A board's modal renders, and is scanned** (#1717). Each seat gets its own
`#bs-game-modal` host in the page, as GameShell gives the board one, so a
`<Teleport to="#bs-game-modal">` modal opens in that seat's host even while
several seats are mounted at once, and `assertNoHiddenInfoLeak` scans that host
as it scans the board. A modal is outside the board, so the board's
`data-element-id`s are not its ancestors: put `data-element-id` on what the
modal shows, or a seat's own card there is checked as if it were anyone's.
Unmount each wrapper when its test is done, which also takes its host out of
the page.

<!-- typecheck: game tests/leak.test.ts -->
```typescript
import { test } from 'vitest';
import { assertNoHiddenInfoLeak, createTestGame, preloadSeatRenderer } from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

await preloadSeatRenderer();

const testGame = createTestGame(GoFishGame, { playerCount: 2 });

test('opponent card rank/suit never appears in the DOM for seat 2', async () => {
  await assertNoHiddenInfoLeak(testGame, 2);
});
```

**Put `await preloadSeatRenderer()` at the top of a test file that renders**
(#354). The first render in a file loads `@vue/test-utils` and compiles
AutoUI's Vue components, which takes seconds on a busy machine, while a render
after that takes milliseconds. At the top level that load happens while Vitest
collects the file, where no test timeout applies; without it the first test
pays for it and can time out under load. It loads once per file, and it throws
the same jsdom message a render does.

**It renders with your project's own `@vue/test-utils`** (#389), resolved from
the directory the tests run in exactly as your own test files resolve it, so a
board renders on the same Vue its components import and re-renders when a test
hands it new props. It is a dependency of BoardSmith (#1578), so npm installs
it with BoardSmith; a game whose own tests import it, as the ones
`boardsmith init` writes do, declares it too. A project where it cannot be
resolved is told to run `npm install --save-dev @vue/test-utils`. The first load also checks that
BoardSmith's UI and your `@vue/test-utils` share one copy of Vue, and refuses,
saying what to change, when they do not (aliasing `vue` to another build of it
is the usual cause). It also supplies the browser APIs jsdom lacks and a board
may rely on, `window.matchMedia` and `ResizeObserver` (#404), answering as a
browser would for a page that is never laid out.

**`subject` is a `TestGame` or a `TestWorld`.** Both answer the same two
questions -- what this seat is SENT, and what the game or world HOLDS -- and the
scan is the difference between them. A persistent world is the case this matters
most for: its hidden information is per-partition and per-seat on every frame, so
another seat's room is not redacted in your projection, it is absent from it.

```typescript
// createTestWorld and assertNoHiddenInfoLeak come from 'boardsmith/testing',
// and WorldBoard from '../src/ui/WorldBoard.vue'

const world = await createTestWorld({ definition: gameDefinition });
await world.take(1, 'stash');

await assertNoHiddenInfoLeak(world, 2, { component: WorldBoard });
```

See `createTestWorld` below for the rest of that harness.

**If your game ships a custom board, pass `component`.** The default renders
AutoUI, and AutoUI's markup says nothing about markup your game wrote itself —
so for a custom-UI game a green result without this option is close to
meaningless, which is exactly the case hidden information matters most:

```typescript
// GameTable is your board, from '../src/ui/components/GameTable.vue'

await assertNoHiddenInfoLeak(testGame, 2, { component: GameTable });
```

The standard scaffold props (`playerSeat`, `isMyTurn`, `availableActions`,
`disabledActions`, `actionController`) are supplied automatically from real game
state and filtered to the props your component declares, so most boards need
nothing else. Add `componentProps` for anything beyond that contract. `gameView`
is always the real per-seat view and cannot be overridden through
`componentProps` — rendering any other tree would invalidate the scan.

**A `TestGame` seat is mounted the way GameShell mounts it** (#390). Its props
come from the state a session publishes for that seat, and its
`actionController` is the real one, wired with the board interaction by
`useTableActionWiring`, the function GameShell uses. So a board starting an
action draws the game's own targets. Two things keep the mount a render: auto
mode is off, so nothing starts or completes by itself, and the controller
refuses to take a move, saying to take it with `testGame.doAction(...)` and
render the seat again.

**The prompt a table board sets is scanned too** (#564). GameShell shows the
text a board passes to `setBoardPrompt` in the action bar, in place of the
pick's own prompt, so the seat reads it. `renderAsSeat` records the last prompt
the board set, and `assertNoHiddenInfoLeak` fails if it names something the
seat may not see. A prompt the board gave back with `setBoardPrompt(null)` is
no longer shown, so it is not checked.

**What the board announces is scanned too** (#1470). A screen reader speaks
every text the board's announcer writes to the seat's live regions, so
`assertNoHiddenInfoLeak` records each one from the mount on, through
`startAction`, a later announcement replacing it included, and fails if one
names something the seat may not see. A spoken sentence is full of counts,
seat numbers and ordinary words, so an announcement leaks a marker only when
it says the marker as a whole word, in any case or as a plural in "s" (or in
"es" after s, x, z, ch or sh) (#1471: "King" in "drew the King", "drew a king"
and "two Kings", not in "Kingdom"), the marker is three or more characters
long, and the seat is not shown that same value or its plural, in any case, on
any element it can see (seat 1 holding a King of its own may hear "Bob asked
for a king"), and the marker is not only part of a longer value the seat is
shown ("Plays AK-47 with Burst Fire" names a visible "AK-47 with Burst Fire",
not a hidden "AK-47", #1720). A one- or two-character hidden value,
such as a rank "7", is therefore never caught in an announcement; check it
with `assertHidden` or by reading the region with `watchLiveRegion`.

A hidden value that is also a common word, or whose plural is one, fails a
clean board this way: a hidden "Will" in "you will draw", a hidden "Her" in
"hers" (#1472). The failure message prints the `allow` entry that accepts that
one announcement. `allow` is asked about each announcement that says a marker,
with `ctx.announcement` set to its text, so the entry exempts the value in that
sentence only, and the same value said anywhere else still fails:

```typescript
await assertNoHiddenInfoLeak(testGame, 1, {
  allow: (marker, ctx) => marker === 'Will' && ctx.elementId === card.id && ctx.announcement === 'you will draw',
});
```

**A table seat is given everything GameShell gives its board** (#406): board
interaction, the game context (`useGameContext()`), the announcer
(`useAnnouncer()`) and animation events (`useAnimationEvents()`). GameShell and
this utility build them with the same function, `useTableSeat`, so a board that
runs inside the shell mounts here with no wiring from you, and a test that
mounts the real shell fails if it ever provides something this does not. The
seat's pending animation events play to the handlers your board registers.

**What the board announces is drawn as the shell draws it** (#1468), for a
table seat and a world seat alike: the announcer writes the seat's live regions
and this utility renders them beside the board with the shells' own
`LiveRegions` component, so a test hears what a screen reader would.
`watchLiveRegion(wrapper, 'polite' | 'assertive')`, from `boardsmith/testing`, records every text the region
is given from the moment it is called, in order, a repeated message included,
and returns a reader that lets pending announcements render first:

```ts
const wrapper = await renderAsSeat(testGame, 1, { component: GameTable });
const said = watchLiveRegion(wrapper, 'assertive');
await wrapper.find('[data-space="3"]').trigger('click');
expect(await said()).toEqual(['That space is taken']);
```

It reads a mounted `GameShell` or `WorldShell` the same way, and throws, saying
so, for a board mounted on its own with `mount()`, which draws no live regions.

**A world seat is given everything WorldShell gives its board** (#413): board
interaction, the shared half of the game context (a world has no `gameState`,
`dueSeats`, `timeTravelDiff` or `turnDeadline`), the announcer
(`useAnnouncer()`) and the world itself (`useWorld()`). WorldShell and this utility build them with the same function,
`useWorldSeat`, from the frame a host would send the seat, and a test that
mounts the real shell fails if it ever provides something this does not. The
seat's `actionController` is the real one: a pick re-asked with answers bound
and a draft's quote are answered by the world itself, and a move, from the
controller or from `useWorld().act()`, is refused, saying to take it with
`world.take(...)` and render the seat again. The frame is one a page has just
attached to: phase `watching`, no notice, no world name, no narration yet, and
the host names no players, so the roster reads "Seat n" for each watching seat.

Pass your own interaction under `BOARD_INTERACTION_KEY` in `provide` to hold a
handle on it; the seat's controller then drives yours. Anything else in
`provide` is merged over what the shell would give, except a key only the other
shell provides (#453): a world seat refuses a table's `gameState`, `dueSeats`,
`timeTravelDiff`, `turnDeadline`, announcer and animation events, and a table
seat refuses `useWorld()`'s key, because a board reading one would pass here and
throw in play. The tests that mount the real shells also fail if the seat is
given a key the shell does not give.

**`tableShellContext(testGame, seat, options?)` / `worldShellContext(testWorld,
seat, options?)`** are the same two shell stubs for a test that calls `mount()`
itself, to mount a part of a board rather than the whole of it. Each resolves to
`{ provide, actionController, stop }`: `provide` holds exactly what the real
shell gives its board, built by the same function, and takes the same `provide`
option, checked the same way. Use one instead of providing `GAME_CONTEXT_KEYS`
by hand; `boardsmith test-step-check` reports a test file that provides, by
hand, a key only one shell provides.

```typescript
const shell = await worldShellContext(testWorld, 1);
const wrapper = mount(RoomReport, { props: { room }, global: { provide: shell.provide } });
// ...
wrapper.unmount();
shell.stop();
```

**To follow one mounted board across several animated moves** (#1805), mount
it once with `tableShellContext` and provide your own animation queue. A seat
mounted by `renderAsSeat` or `tableShellContext` holds the one frame it was
built from: it plays the events pending at mount, and nothing after. So build
the queue with `createAnimationEvents` over a ref holding the seat's frame,
provide it under `ANIMATION_EVENTS_KEY`, and after each move hand the ref that
move's frame, `buildPlayerState(testGame.runner, seat)` from
`boardsmith/session`. Hand over every frame, in order: a move's frame carries
only that move's events, so a test that skips one skips its events. If the
board draws from its props, give it each frame's view with `wrapper.setProps`
too. Given a board that plays a `shot` event:

<!-- typecheck: game src/ui/shot-board.ts -->
```typescript
import { defineComponent, h, ref } from 'vue';
import { useAnimationEvents } from 'boardsmith/ui';

export const ShotBoard = defineComponent({
  name: 'ShotBoard',
  setup() {
    const shots = ref<unknown[]>([]);
    useAnimationEvents()?.registerHandler('shot', async (event) => void shots.value.push(event.data.shot), { skip: 'run' });
    return () => h('ol', shots.value.map((shot) => h('li', { class: 'shot' }, `Shot ${shot}`)));
  },
});
```

the test mounts it once and plays two moves through it:

<!-- typecheck: game tests/shot-board.test.ts -->
```typescript
// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { effectScope, shallowRef } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { buildPlayerState } from 'boardsmith/session';
import { createTestGame, preloadSeatRenderer, tableShellContext } from 'boardsmith/testing';
import { ANIMATION_EVENTS_KEY, createAnimationEvents } from 'boardsmith/ui';
import { BattleGame } from '../src/game.js';
import { ShotBoard } from '../src/ui/shot-board.js';

await preloadSeatRenderer();

test('the board plays the shot of each move', async () => {
  const testGame = createTestGame(BattleGame, { playerCount: 2 });
  const frame = shallowRef(buildPlayerState(testGame.runner, 1));
  const scope = effectScope();
  const events = scope.run(() => createAnimationEvents({ frame: () => frame.value }))!;
  const shell = await tableShellContext(testGame, 1, { provide: { [ANIMATION_EVENTS_KEY]: events } });
  const wrapper = mount(ShotBoard, { global: { provide: shell.provide } });

  // The game's `fire` action calls game.animate('shot', { shot: target }).
  for (const target of ['a1', 'b2']) {
    testGame.doAction(1, 'fire', { target });
    frame.value = buildPlayerState(testGame.runner, 1);
    await flushPromises();
  }

  expect(wrapper.findAll('.shot').map((shot) => shot.text())).toEqual(['Shot a1', 'Shot b2']);
  wrapper.unmount();
  shell.stop();
  scope.stop();
});
```

`flushPromises` lets the queue run the handlers the new frame started. The
board's own controller still refuses to take a move, so each move goes through
`testGame.doAction`. Only the animation queue follows the moves. The seat's
action controller and game context keep the frame from mount, and the
controller waits on the seat's own queue, not yours, so start from a frame
with no events pending, or the controller holds back, up to that queue's
three-second handler wait, for a handler that never registers there. The queue is never reset either, so an undo or a restore
between moves is not followed: its events are dropped.

When the test needs the controller's gating and a live game context too, run
the real `GameShell` in the browser, as [Browser
Testing](../browser-testing.md) describes. To take the frames from a real
host instead of building them, play the moves with `createHeadlessSession`
(above, from `boardsmith/testing`), whose `broadcasts` record every frame each
seat is sent. Read them in order: `send()` resolves only after any bot seat
has replied, so one call can publish several frames, and `playerState()`
returns only the latest.

**To render or scan a board with an action open, pass `startAction`** (#405).
A board draws its targets while an action is open, and a target can carry what
it hides: a blind pick labelled with the card's face is invisible to a scan of
the board at rest. `startAction` opens the action on the seat's controller once
the board has mounted, as a player would, so the targets and their labels are
the game's own; `args` fills its first picks to reach a later one. Both
functions take it:

```typescript
await assertNoHiddenInfoLeak(testGame, 1, { component: GameTable, startAction: { name: 'peek' } });

const wrapper = await renderAsSeat(testGame, 1, { component: GameTable, startAction: { name: 'placePack' } });
// the board shows the spaces placePack may target
```

It fails, saying why, when the seat may not take the action now, when the
action does not stay open (one with nothing left to choose completes at once,
and the controller refuses to take a move). It works the same on a world seat;
a world action that quotes stays open awaiting confirmation once its picks are
filled, with the world's quote for the draft on `actionController.actionQuote`.
`assertNoHiddenInfoLeak` passes every other option on to the mount too,
`provide` included.

`assertNoHiddenInfoLeak` derives forbidden markers by diffing each element's
*unfiltered* `toJSON()` against its node in the final `toJSONForPlayer(seat)`
tree, so it honors a game's `static playerView` hook automatically. The Game
root is checked too, except its engine root fields (such as `tutorialProgress`)
and the public `persist` record; a `persistPrivate` value is a marker. Pass an
`allow` predicate to exclude known-safe, coincidentally-colliding substrings
(the predicate is scoped **per elementId**, not global).

A visible element may show its own values even where they contain a hidden
one: a face-up "AK-47 with Burst Fire" drawn on a surface is no leak of a hidden
"AK-47" (#1720), and the rest of that surface is still checked. "Its own" means
the element the surface sits under, the nearest `data-element-id` ancestor, so
give each card its own `data-element-id`. A hand or cell whose label lists its
cards without them is checked against every hidden value, and a visible name
there that contains one fails until `allow` accepts it:

```typescript
await assertNoHiddenInfoLeak(testGame, 2, {
  // e.g. single-character rank/suit values that legitimately collide with
  // unrelated visible text elsewhere in the DOM.
  allow: (marker, ctx) => ctx.attribute === 'rank' || ctx.attribute === 'suit',
});
```

**Always pair a leak assertion with a positive control** — a test that
deliberately splices a real hidden identity into the rendered view (via a
`gameViewOverride`) and asserts `assertNoHiddenInfoLeak` *throws*. Without
this, a broken matcher that never fires would pass silently forever. See
`~/BoardSmithGames/go-fish/tests/no-hidden-info-dom-leak.test.ts` for a
worked flagship example (natural leak-free assertion + positive control).

### Animation Traces (ANIM test mode)

Assert what actually animated — headlessly, no browser, no visual diffing —
by turning on animation test mode before driving actions and reading back a
structured trace afterward.

<!-- typecheck: game tests/animation.test.ts -->
```typescript
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  createTestGame,
  enableAnimationTestMode,
  getAnimationTrace,
  clearAnimationTrace,
  disableAnimationTestMode,
} from 'boardsmith/testing';
import { GoFishGame } from '../src/game.js';

const testGame = createTestGame(GoFishGame, { playerCount: 2 });

beforeEach(() => enableAnimationTestMode());
afterEach(() => disableAnimationTestMode());

test('asking for a card flies it from the pond to the hand', () => {
  clearAnimationTrace();
  testGame.doAction(1, 'ask', { target: 2, rank: '7' });

  const trace = getAnimationTrace();
  expect(trace).toContainEqual(
    expect.objectContaining({ kind: 'fly', element: '7', from: 'pond', to: 'hand' }),
  );
});
```

Each `AnimationTrace` entry has the shape `{ kind, element, from, to, meta? }` —
`element`/`from`/`to` hold assertable container/element **identity** strings
(never hidden-info payloads); richer data like rects/deltas lives under
`meta`. Test mode is `OFF` by default and independent of
`prefers-reduced-motion` (that's a distinct accessibility concern, not a
test-harness one) — always `enableAnimationTestMode()` explicitly in a
`beforeEach`, and `clearAnimationTrace()` between assertions in the same test
to avoid cross-action trace bleed. See
`~/BoardSmithGames/demo-animation/tests/animation-trace.test.ts` for a
worked composable-level example.

### Headless Simulation (SIM)

**`createHeadlessSession`** (from `boardsmith/testing`) drives a game to
completion the same way a real hosted session would, without any WebSocket
or storage layer — the seeded-run building block behind CI smoke tests and
reproducible agent benchmarking:

<!-- typecheck: game tests/headless.ts -->
```typescript
import type { GameDefinition } from 'boardsmith/session';
import { createHeadlessSession } from 'boardsmith/testing';

// gameDefinition is your game's exported definition (src/rules/index.ts)
export async function playOne(gameDefinition: GameDefinition) {
  const session = createHeadlessSession(
    gameDefinition,
    { playerCount: 2, seed: 'ci-seed-1' },
    [{ seat: 2, level: 'easy' }], // optional bot seats
  );

  await session.start();
  await session.send(1, { type: 'action', actionName: 'ask', player: 1, args: { target: 2, rank: '7' } });
  // session.broadcasts accumulates each structuredClone'd broadcast for assertions
  return session.broadcasts;
}
```

For a project-level CI check with no test file to write at all, use the
`boardsmith simulate` CLI. It plays many seeded games of your project's game
at each player count and reports, per player count, win share by seat, tie
rate, game length in actions and the game's own metrics (see
[the balance report](./sim.md#the-balance-report)):

```bash
boardsmith simulate --games 50 --seed ci-run-1 --players 2,4 --json
```

- `--games` — games per player count (default `10`)
- `--players` — player counts, comma-separated (default: every count from the
  game's `minPlayers` to its `maxPlayers`)
- `--policy` — who plays the seats (repeatable): a name for every seat
  (`--policy greedy`) or `seat=name` for one seat (`--policy 2=random`).
  `random` and `mcts:<level>` (`easy`, `medium`, `hard` or an iteration count)
  are built in; any other name is one of the policies your project's
  `src/sim/index.ts` exports (see [boardsmith/sim](./sim.md)). Seats no flag
  names play `random`.
- `--seed` — base seed; re-running with the same seed reproduces the same
  set of per-game seeds
- `--replay` — one game's own seed (as a failing game reports it): plays
  exactly that game instead of a batch, so it cannot be combined with
  `--games`, `--seed` or `--jobs`, `--players` must name its one player
  count, and each `--compare` must give one value
- `--game-option` — a declared game option as `key=value` (repeatable)
- `--compare` — play variants side by side on the same seeds:
  `policy=<a>,<b>`, a declared game option (`hand=5,7`) or a data file the
  rules import and the files to play in its place
  (`src/rules/data/loot.csv=data/loot-75.csv,data/loot-85.csv`). Repeat it for
  every combination, at most 12 (see
  [comparing variants](./sim.md#comparing-variants))
- `--jobs` — worker threads to play on (default: the number of cores); the
  output is the same whatever the count (see
  [parallel runs](./sim.md#parallel-runs))
- `--json` — machine-readable output: `{ run, games, report }`, where `games`
  lists only the games that did not finish (`{ index, seed, players, status,
  turns, winner, error?, productionOnly? }`, where `productionOnly: true`
  marks a game that failed in production mode but finished when played again
  in development mode, so it has no replay line) and `report` is one entry per
  player count, or `null` when any game did not finish
- `--csv` — the report as CSV, one statistic per row (see
  [the balance report](./sim.md#the-balance-report)); cannot be combined with
  `--json`. A run with an unfinished game writes no rows and prints its
  failures to stderr

A game stops as hung after 10,000 actions; there is no per-game time limit.
Exit code is `0` only if every game finishes. Any game that does not prints
its failure and a replay line, sets exit code `1`, and the run prints no
statistics, so `boardsmith simulate` can gate CI directly. The command has no
`isResting`: a game whose ending is not built yet never reports a game
complete here. Gate such a game with a `simulateRandomGames` test that
declares its rest, and use this command once the game can end.

```
Game 3 stuck (seed ci-run-1-2-3) after 14 action(s).
  No playable move for player 2. ...
  Replay: boardsmith simulate --replay ci-run-1-2-3 --players 2
```

A per-game seed is not a base seed: `--seed ci-run-1-2-3` would derive new
games from it. The replay line names the game's own seed with `--replay`,
its seat count, every `--game-option` and every `--policy` the run used, so
running it as printed reproduces the exact failure deterministically — see [Determinism & Seeding](../agent-control.md#determinism--seeding)
for why the same seed always replays identically.

### Flow-Position Debugging (FLOW)

When a test or agent needs to know exactly where a game's flow currently is
— which phase, which named step, how deep into nested `loop()`/`eachPlayer()`
nodes — use `testGame.game.getFlowDebugInfo()`/`describeFlowPosition()` instead of manually
inspecting `FlowState`:

```typescript
const info = testGame.game.getFlowDebugInfo(); // FlowDebugInfo
console.log(info.describe()); // e.g. "phase 'playing', step 'discard', awaiting seat 1"
info.phase; // current FlowState.currentPhase
info.step;  // named step, or the node's type when unnamed
info.path;  // the raw FlowPosition path that produced this
```

`FlowDebugInfo` is also embedded automatically in `doAction` and assertion
failure messages (`assertActionAvailable`,
`toDebugString`) — you don't need to call it manually just to get a
readable diagnostic on a failing test.

A half-finished multi-pick action lives in the session, not in `TestGame`: drive it pick by pick with the `selectionStep` op ([session.md](./session.md)).

To see **why** a choice is disabled (not just that it is), use
`TestGame.getActionSpaceWithChoices(seat)` — it composes the existing
`getActionSpace()` + `getSelectionChoices()` calls into one view where every
choice carries a `disabled`/reason flag, rather than writing a new
availability evaluator per test:

```typescript
const spaceWithChoices = testGame.getActionSpaceWithChoices(1);
// spaceWithChoices.actions[0].selections[0].choices — [{ value, disabled, reason? }, ...]
```

### Driving a Persistent World

A world is not a table and `TestGame` cannot drive one: a world keeps only named
partitions resident, has no turn, and answers a seat with a PRUNED projection
rather than a redacted whole tree. `createTestWorld` is the harness for it.

<!-- typecheck: game tests/world.ts -->
```typescript
import type { GameDefinition } from 'boardsmith/session';
import { createTestWorld } from 'boardsmith/testing';

// gameDefinition is your world's exported definition (src/rules/index.ts)
export async function explore(gameDefinition: GameDefinition, ship: number) {
  const world = await createTestWorld({ definition: gameDefinition });

  await world.take(1, 'stash');              // take one of seat 1's offers
  await world.advanceClock(600_000);         // and run whatever falls due, at its own due
  await world.wake();                        // drop everything resident, rebuild from the store

  const seen = await world.getPlayerView(2);
  seen.state;              // the pruned per-seat tree a board is handed as `gameView`
  seen.offers;             // every action offered to this seat
  seen.availableActions;   // their names, as the world shell hands them to a board
  seen.disabledActions;    // name -> why it is offered but cannot be taken
  seen.canAct;             // does this seat hold an offer it can actually take?
  seen.revision;           // which committed state this frame is of
  seen.presence;           // the watching seats, as world_state.presence carries them

  await world.resolvePick(2, 'build', 'crew', { ship });  // re-ask a pick with answers bound
  await world.quote(2, 'boost', { weeks: 2 });            // price a draft with the action's .quote()
  await world.unredactedElements();   // the whole world, which no single seat can see
}
```

Options: `definition` (required), `seed`, `elementIdKey`, `budgets`, `now`, and
`watching` — which seats hold a socket, since presence is an input to an offer.
`elementIdKey` is the world's element id key (#482); a fresh one is minted per
test world unless a test passes one to get the same ids from two worlds.

`getPlayerView` is assembled by the same two calls `boardsmith dev` makes to fill
a `world_state` and a `world_offers` frame, over one world lock, carrying one
revision between them. It is the host's projection rather than a second
implementation of it, which is what makes `assertNoHiddenInfoLeak(world, seat,
…)` above worth running.

## See Also

- [Common Pitfalls](../common-pitfalls.md) - Common issues and solutions
- [boardsmith](./index.md) - Core game engine
- [Agent Control](../agent-control.md) - Scriptable dev host, structured errors, determinism & seeding
