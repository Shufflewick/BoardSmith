# Teaching & Tutorials

This guide is the single authoring reference for BoardSmith's teaching primitives. It covers how to write a tutorial, author predicate triggers that auto-advance steps, verify your tutorial in CI, surface bot-powered hints and a narrated bot-vs-bot demo, add per-action help text, and lock down teaching features for competitive sessions.

Two games are used throughout as side-by-side worked examples: **checkers** (grid game, notation anchors) and **go-fish** (card game, name anchors). Reading both examples together reveals the parity contract every UI must honor.

---

## 1. Authoring a Tutorial

### The TutorialDefinition shape

Attach a tutorial to your game definition via the `tutorial` field. It takes a `TutorialDefinition`:

```typescript
// src/engine/tutorial/types.ts
export interface TutorialDefinition {
  learnerSeat: number;
  steps: TutorialStep[];
  setup?: (game: Game) => void;
  seed?: string;
}
```

A tutorial is a way a game starts, not something a player opens mid-game. A game is created in tutorial mode or it is not, and the mode is fixed at creation (see [Tutorial lifecycle](#tutorial-lifecycle)). In tutorial mode the learner is the only person at the table: the game's bot plays every other seat, so a game must define a `bot` to offer a tutorial.

`learnerSeat` is the seat the learner plays (1-indexed). It is required, because a tutorial's preset, gates and predicates are all written for one seat. A table without that seat (a `learnerSeat` of 3 at a two-player table) cannot be created in tutorial mode. `steps` is the ordered sequence of teaching beats. `setup` is an optional callback run once, when the game is created, after the game's own opening (the flow's `setup` and the `execute` nodes before the first step that needs input) and before the first step activates: use it to put the board into a deterministic preset. The seat offered the opening move is offered what the board after `setup` allows. `seed` is the seed a tutorial-mode game plays from, in place of the table's, so the draws and the bot's replies line up the same way every time.

The game's flow runs as it always does, so the seat that opens it opens the tutorial. When that is a bot seat, the bot moves first.

```typescript
// ~/BoardSmithGames/checkers/src/rules/tutorial.ts
export const CHECKERS_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  setup: (game) => (game as CheckersGame).resetToTutorialPreset(),
  steps: [ /* ... */ ],
};

// ~/BoardSmithGames/go-fish/src/rules/tutorial.ts
export const GO_FISH_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  setup: (game) => (game as GoFishGame).resetToTutorialPreset(),
  steps: [ /* ... */ ],
};
```

### A course of lessons

A game can split its tutorial into independent lessons, so a learner can go straight to an advanced lesson without playing the earlier ones. Give the `tutorial` field a `TutorialCourse` instead of a single `TutorialDefinition`:

```typescript
// src/engine/tutorial/types.ts
export interface TutorialLesson extends TutorialDefinition {
  id: string;        // stable id a host starts the lesson by; unique within the course
  title: string;     // what the lesson teaches, as a list of lessons shows it
  chapter?: string;  // the chapter it belongs to
}

export interface TutorialCourse {
  lessons: TutorialLesson[];
}
```

Each lesson is a whole tutorial: its own `learnerSeat`, `seed`, `setup` and `steps`, the same gates, annotations and scripted moves, and the game's bot at every other seat. Step ids need only be unique within a lesson. The order of `lessons` is the suggested order and nothing more: any lesson can be started first, and finishing one says nothing about the others. A chapter's lessons sit next to each other in `lessons`, in the order the chapters come. Creating a tutorial-mode game is refused when two lessons share an id or a chapter is split by other lessons.

Every lesson plays in a game of its own, started with `{ type: 'start', tutorial: { lesson: '<id>' } }` (see [Tutorial lifecycle](#tutorial-lifecycle)). Retrying a lesson is starting it again, from a fresh game. A single tutorial needs no change: it is still started with `tutorial: true`.

### TutorialStep fields

Each step is a `TutorialStep`:

```typescript
// src/engine/tutorial/types.ts
export interface TutorialStep {
  id: string;                          // unique identifier within this tutorial
  gate: TutorialGate;                  // restricts the learner's legal action set
  content?: Annotation[];              // annotation overlay content for this step
  advanceWhen?: TutorialAdvanceCondition; // predicate that auto-advances to the next step
  suppressAutoFill?: boolean;          // prevent auto-fill of single-enabled choices
  suppressAutoFillFor?: string;        // scope suppressAutoFill to one named selection
}
```

- **`id`** — used as the key in `TutorialProgress.stepId` and surfaced to the client in `TutorialStepView.stepId`.
- **`gate`** — the learner may only perform actions that pass this gate (details below).
- **`content`** — annotation overlays shown during this step. Absent means no annotation.
- **`advanceWhen`** — a labeled predicate record; when all predicates return `true` the tutorial automatically advances. Evaluated by the same `evaluateConditionWithTrace` evaluator used by action `ObjectCondition`, giving consistent debug traces.
- **`suppressAutoFill`** — when `true`, prevents the engine's auto-fill of single-enabled selections for this step. (Auto-fill itself is normal play behaviour, not a tutorial mechanism — see [Single-Choice Auto-Fill](./actions-and-flow.md#single-choice-auto-fill) for what it does outside a tutorial.) Use when the teaching goal is for the learner to explicitly click a piece or choice; auto-fill would skip the teaching beat before the learner interacts. When `suppressAutoFillFor` is also set, suppression is scoped to that one named selection.

### Action gating

A step's `gate` is either a declarative **allow-list** or a **labeled predicate condition**.

**Allow-list (TutorialGateAllowList)** — the pit-of-success path:

```typescript
// src/engine/tutorial/types.ts
export interface TutorialGateAllowList {
  action: string;
  selections?: Record<string, SelectionMatcher>;
}
```

`action` is the only action name permitted on this step. `selections` optionally restricts individual selection values. Each value in `selections` is a `SelectionMatcher`: field-equality matching against the selection value.

**Action set (TutorialGateActionSet)** — for a step where the learner may use any of several actions, such as a deployment step where they place a piece, reposition it and check in:

```typescript
gate: { actions: { place: { selections: { piece: { value: 'tank' } } }, reposition: {}, checkIn: {} } }
```

Each key of `actions` is a permitted action, with its own optional `selections` as in the allow-list. Every other action is disabled, in the action panel and in the rules alike.

**SelectionMatcher matching rules** (from `src/engine/tutorial/gate.ts`, `selectionMatchesValue`):

| Value type | Matcher form | How it matches |
|---|---|---|
| Element (object with `id`/`notation`/`name`) | `{ id: 42 }` | `id` field wins; `notation` next; `name` last |
| Choice object (e.g. `{ toNotation: 'd4' }`) | `{ toNotation: 'd4' }` | all matcher fields must equal corresponding fields |
| Primitive string/number (e.g. `'7'`, `2`) | `{ value: '7' }` | strict `===` equality; number `7` does NOT match string `'7'` |

The `{ value: primitiveValue }` form was added in v4.2 (Phase 112) to support `chooseFrom()` actions that return primitive strings or numbers as choices — the primary use case being rank selection in card games.

**Examples from the real games:**

```typescript
// Checkers: gate piece by name, no destination restriction
// ~/BoardSmithGames/checkers/src/rules/tutorial.ts
gate: {
  action: 'move',
  selections: {
    piece: { name: TUTORIAL_PIECE_NAME },  // 'tutorial-p1'
  },
},
suppressAutoFill: true,
```

```typescript
// Go Fish: gate ask to opponent seat 2 (player-choice object) and rank '7' (primitive string)
// ~/BoardSmithGames/go-fish/src/rules/tutorial.ts
gate: {
  action: 'ask',
  selections: {
    target: { value: 2 },   // opponent at seat 2 (playerChoices delivers the seat number)
    rank: { value: '7' },   // rank '7' as primitive string (v4.2 matcher fix)
  },
},
suppressAutoFill: true,
```

**Labeled-predicate gate (TutorialGateCondition)** — an escape hatch when the allow-list is insufficient:

```typescript
// src/engine/tutorial/types.ts
export type TutorialGateCondition = Record<string, (ctx: TutorialGateContext) => boolean>;
```

All predicates must return `true` for the gate to pass (AND semantics). The failing label is surfaced in disabled-reason strings.

### Gate context

Both gate predicates and `advanceWhen` predicates receive a `TutorialGateContext`:

```typescript
// src/engine/tutorial/types.ts
export interface TutorialGateContext {
  game: Game;   // current game instance — read-only; do NOT mutate
  seat: number; // 1-indexed seat of the tutorial learner
}
```

**Important:** `TutorialGateContext` has `game` and `seat` only. There is no `lastActionResult`. All predicates must derive their signal from game state alone — reading `game.someProperty`, calling `game.getPlayer(seat)`, etc.

### Tutorial lifecycle

A game is created in tutorial mode by its `start` op, which a host sends through `executeOp` (`src/session/stateless-ops.ts`):

```typescript
{ type: 'start', tutorial: true }                  // runs the game's opening, then the tutorial's setup, and activates step 1 for the learner
{ type: 'start', tutorial: { lesson: 'capture' } } // the same, for one lesson of a course
{ type: 'exitTutorial', player: seat }             // the learner leaves the tutorial early; the game ends
```

`SnapshotSessionHost.start({ tutorial })` sends the first; state every seat but the learner's as a bot (`setBotSeats`) before it. `createHeadlessSession(definition, { playerCount, tutorial })` and `boardsmith dev --tutorial` (`--tutorial <lesson>` for a course) do both for you. A course refuses `tutorial: true` and a lesson it lacks, listing its lessons, and a single tutorial refuses a lesson. Creating a tutorial-mode game is refused, with an error that says why, when the game defines no tutorial, when it has no bot and the table seats more than one player, when the table has no learner seat, when teaching is locked, and when the host passes a `seedSnapshot`.

No op enters a tutorial in a game created without one, and `exitTutorial` is refused for a seat that is not playing one, so no seat can end an ordinary game with it.

There is no op to advance a step. After every move, `executeOp` runs the auto-advance pump for the learner, so a step moves on when its `advanceWhen` predicate is true.

`TutorialProgress.status` progresses through: `'running'` → `'completed'` (all steps passed) or `'exited'` (learner quit early). Gate enforcement is active only while it is `'running'`. When it leaves `'running'`, the engine ends the game (`game.finish()`, which names winners only if the game overrides `getWinners()`), so no seat can play on past the tutorial.

Every op's `status.tutorial` tells the host how a tutorial-mode game stands: `{ lesson?, outcome }`, where `lesson` is the course lesson being played and `outcome` is `'running'`, `'completed'`, `'defeated'` or `'exited'`. A game that ends on its own before the steps do is `'defeated'`, whoever won it: game over alone is never a success. Only `'completed'` earns a lesson's completion, and only for the lesson it names.

### Playing a tutorial in the browser, with no server

For a game that defines a tutorial, `boardsmith build` also writes `dist/ui/tutorial.html`, `tutorial.js` and `tutorial-worker.js`. Opened from the same origin as the game's `index.html`, `tutorial.html` frames that page and runs the rules and the bot in a Web Worker, so a visitor plays the tutorial with no account and no server. The worker seats the fewest players the game takes, as `boardsmith dev --tutorial` does. It creates the game in tutorial mode and nothing else. It offers the page only the play ops (`action`, `selection_step`, `resolve_choices`, `cancel_action`, `undo`) and records nothing. It computes each `externalResult` step itself, as `boardsmith dev` does, so a lesson plays on through a battle to the next deployment. A lesson has no clock in either host: a timed step waits for the learner.

A single tutorial starts at once. A course opens on its lesson list: chapters, each lesson's title, which lessons are completed, and the earliest unfinished one recommended, with "Start from the beginning" and "Continue". Every lesson can be started, completed ones again. `tutorial.html?lesson=<id>` starts that lesson straight away, ahead of any progress; an id the course lacks is named and the list shown.

Every attempt runs in a fresh worker and game frame, so a retry starts from a fresh game and nothing late from the replaced attempt reaches it. A bar above the game names the lesson and the attempt and offers "Leave lesson". When the lesson ends, the page waits for the game to show its end, then says how it went: complete, defeated (the game ended before the lesson did) or left. Only a completed lesson counts. It offers Retry, the next lesson, the lesson list and, when framed, "Play a real game".

The browser holds the whole game, seed and hidden cards included, so nothing a browser-hosted tutorial plays may become a real game or count toward anything. To a host that frames it, `tutorial.html` is a table page: it passes each game's `game_ready` up and the host's `safe_area` down. These messages (`TutorialHostMessage` and `TutorialPageMessage` in `src/ui/tableProtocol.ts`) are what it adds:

| Message | Direction | Meaning |
|---|---|---|
| `tutorial_course { lessons }` | page to host | The course's lessons `{ id, title, chapter? }`, sent once they are known. A single tutorial sends none. |
| `tutorial_started { attempt, lesson? }` | page to host | An attempt began. `attempt` numbers the attempts on this page. |
| `tutorial_ended { attempt, lesson?, outcome }` | page to host | That attempt ended, after its game played back: `completed`, `defeated` or `exited`. |
| `game_over_shown` | page to host | The whole tutorial is done: every lesson of the course completed, in any order, or the single tutorial completed. It is sent once, never for one lesson's game or a defeat. |
| `tutorial_snapshot { attempt, lesson?, actionCount, snapshot }` | page to host | The running lesson's game after each move, for a host to save and resume from. A move that only picks part of an action sends none, and an ended lesson sends none. |
| `tutorial_play_requested` | page to host | The learner asked for a real game. |
| `tutorial_progress { completed }` | host to page | Lesson ids the learner completed before; the list marks them. |
| `tutorial_select { lesson }` | host to page | Start that lesson now, or name it and show the list when the course lacks it. |
| `tutorial_resume { lesson?, snapshot }` | host to page | Resume that lesson (none for a single tutorial) from a snapshot the page sent, ending any attempt that is running. Sent before the page lists its lessons, it plays in the first game. The lesson fails with the reason when the snapshot is of another game, another lesson, or a lesson that has ended. Retry starts it from the beginning. |
| `tutorial_theme { theme?, scheme? }` | host to page | The `theme` and `scheme` an `init` carries, accepted at any time. The page wears them, lesson list included, and passes them in each game's `init` with the learner's seat, again whenever they change. |

Opened on its own, the page keeps progress only while it stays open. A host that saves each `tutorial_snapshot` and the `tutorial_progress` it tracks can bring a learner back to the move they left, after a reload or a phone call.

The page paints with the game shell's tokens and the game's own `src/ui/theme.css`, which `build` inlines into it, so the lesson list and the lesson bar wear the game's colours before any game frame exists. A palette set only through `applyTheme()` in code reaches the games but not this page; move it to `theme.css` (see "A game's `theme.css`" in [ui-components.md](./ui-components.md)).

### Scripted moves for the bot seats

On any step, `scriptedMove` names the move a bot seat makes while that step is active. The engine calls it each time a seat other than the learner is due, with that seat; return `undefined` and the bot chooses its own move. `args` are written as an `action` op carries them: an element pick by its id, a choice by its value.

<!-- typecheck: game src/tutorial/scripted.ts -->
```typescript
import type { TutorialStep } from 'boardsmith';

export const reply: TutorialStep = {
  id: 'opponent-asks',
  gate: { action: 'ask' },
  scriptedMove: ({ seat }) => (seat === 2 ? { action: 'ask', args: { target: 1, rank: '7' } } : undefined),
};
```

The scripted move is answered by `botSuggest`, and by `botPosition` in place of a position to search, so a host plays it exactly as it plays a bot's own move.

### Annotation overlay targets

A step's `content` is an array of `Annotation` objects. Each annotation combines explanatory text with an optional `AnnotationTarget`:

```typescript
// src/engine/tutorial/types.ts
export type AnnotationTarget =
  | { kind: 'element'; ref: ElementRef }   // highlight a board element
  | { kind: 'action'; actionName: string } // highlight an action button
  | { kind: 'panel' };                     // highlight the action panel as a whole
```

`ElementRef` carries `{ id?, name?, notation? }` — at least one field must be set. The overlay resolution precedence is `id` > `notation` > `name` (mirroring `matchesRef` in `useBoardInteraction`).

```typescript
// Annotation on a board square (checkers, by notation):
{
  text: `Jump to ${TUTORIAL_LAND1_NOTATION} to capture!`,
  target: { kind: 'element', ref: { notation: TUTORIAL_LAND1_NOTATION } },
}

// Annotation on a named card (go-fish, by name):
{
  text: 'Ask your opponent for a rank you hold. Select a 7 and ask your opponent!',
  target: { kind: 'element', ref: { name: '7H' } },
  placement: 'top',
}
```

The `placement` field is optional; `'auto'` (default) anchors near the target element when one is present.

---

## 2. Predicate Triggers

`advanceWhen` is a labeled predicate record. All predicates must pass simultaneously (AND semantics). Evaluation happens post-action via the shared `evaluateConditionWithTrace` evaluator.

### Writing inline predicates

```typescript
// Advance when continuingPiece is set (checkers multi-jump detected)
// ~/BoardSmithGames/checkers/src/rules/tutorial.ts
advanceWhen: {
  'capture executed, more jumps available': (ctx): boolean => {
    return (ctx.game as CheckersGame).continuingPiece !== null;
  },
},

// Advance when the learner's hand grows (go-fish ask hit)
// ~/BoardSmithGames/go-fish/src/rules/tutorial.ts
advanceWhen: {
  'got cards from ask': (ctx): boolean => {
    const game = ctx.game as GoFishGame;
    const learner = game.getPlayer(ctx.seat) as GoFishPlayer;
    return game.getPlayerHand(learner).count(Card) > 3;
  },
},
```

### The whenForced predicate helper

One named helper ships in `src/engine/tutorial/predicates.ts`:

<!-- typecheck: game src/tutorial/steps.ts -->
```typescript
import { whenForced, type TutorialStep } from 'boardsmith';

export const steps: TutorialStep[] = [
  // Advance when an action becomes the ONLY option:
  { id: 'forced-action', gate: { action: 'capture' }, advanceWhen: { ...whenForced('capture') } },
];
```

`whenForced(actionName)` fires when the Action Panel would show the learner exactly one action, `actionName`: the open step offers the learner's seat only that action whose condition holds. An action the open step does not offer never counts, and it never fires while the step is waiting on another seat. Do not use it as a substitute for a custom predicate that reads a specific game property (see the checkers `capture-tip` step, which uses `playerHasCaptures` directly because `move` is never the sole available action — `endTurn` is always also offered).

To advance after the learner's Nth turn, keep a turn counter in your game and read it in a custom predicate, as above.

### Auto-advance caveat (R-05)

When a step's `advanceWhen` is already true at the moment the tutorial starts (or immediately after the previous step fires), the auto-advance pump advances through it in the same pump iteration. The step IS taught — it transitions — but it may not appear separately in `simulateTutorial`'s `stepsVisited` if the pump advances past it before the step snapshot is captured. This is a known dwell-time UX limitation (R-05 backlog). Design teaching beats that require at least one learner action to advance whenever possible; instant auto-advance steps are best used as brief contextual tips between interactive beats.

---

## 3. CI-Verifiable Tutorial Tests

### simulateTutorial and assertTutorialCompletes

Import from `boardsmith/testing`:

<!-- typecheck: game src/simulatetutorial-and-asserttutorialcompletes.ts -->
```typescript
import {
  createTestGame,
  simulateTutorial,
  assertTutorialCompletes,
} from 'boardsmith/testing';
import type { TutorialScenarioMove } from 'boardsmith/testing';
```

**Pattern:**

```typescript
const testGame = createTestGame(MyGame, {
  playerCount: 2,
  seed: 'pinned-seed',    // reproducible
  tutorialSetup: true,    // applies your game's tutorial board preset
});

// Called once, after the tutorial has started and its setup has run,
// so the moves name the elements setup placed.
const scenario = (game: MyGame): TutorialScenarioMove[] => [
  { action: 'move', args: { piece: game.first(Piece, 'learner-piece')!, ... }, expectStep: 'step-2-id' },
  { action: 'endTurn' },
];

const result = simulateTutorial(testGame, MY_TUTORIAL, {
  scenario,
  seed: 'pinned-seed',
});

assertTutorialCompletes(result);

// Assert specific teaching beats were visited
expect(result.stepsVisited).toContain('step-1-id');
expect(result.stepsVisited).toContain('step-2-id');
```

`simulateTutorial` runs the tutorial for its `learnerSeat`: each scripted move is made by that seat unless the move names its own `seat`. It starts the tutorial exactly as a game created in tutorial mode does (the same function): it applies `setup` after the game's opening and gives only the learner a tutorial, so another seat's moves are never gated and a move's `expectStep` names the learner's step (#914). It does not play `scriptedMove`: name the other seats' moves in the scenario. A tutorial with a `seed` is refused unless the `TestGame` was created with that seed. The game ends when the tutorial completes, as it does in play. The scenario is a function of the game, not a list: `simulateTutorial` calls it once, after `setup` has run, so its moves name the elements `setup` left on the board. A reference taken before the call would name an element `setup` may have replaced (#1079). It runs the scripted scenario through the engine's own `autoAdvanceTutorial` pump and `getDisabledActions` gate — no second evaluator. Three drift dimensions are detected:

1. **Gate drift** — a scripted action excluded by the active step's gate throws with the step id and gate reason.
2. **Predicate drift** — a move with `expectStep` set throws `"Tutorial drift (predicate): ..."` if `advanceWhen` did not advance to that step.
3. **Non-completion** — `assertTutorialCompletes` throws if `result.completed` is false.

### The green→red demonstration

The tutorial test is a **living regression test** for the game rules it teaches. If a rule change breaks the mechanic the tutorial covers, the test goes red — proving the tutorial is authored against real engine behavior.

**Checkers example** (`~/BoardSmithGames/checkers/tests/tutorial.test.ts`):

```typescript
// RED: mandatory-capture rule removed
it('break: playerHasCaptures patched to false → tutorial stalls at capture-tip', () => {
  const testGame = createTestGame(CheckersGame, {
    playerCount: 2,
    seed: 'checkers-tutorial-pinned',
    tutorialSetup: true,
  });
  // Simulate removing the mandatory-capture rule.
  // capture-tip.advanceWhen calls game.playerHasCaptures(player) → false → never fires.
  testGame.game.playerHasCaptures = () => false;

  expect(() =>
    simulateTutorial(testGame, CHECKERS_TUTORIAL, { scenario: (game) => buildWalkthrough(game) }),
  ).toThrow(/Tutorial drift/);
});
```

**Go Fish example** (`~/BoardSmithGames/go-fish/tests/tutorial.test.ts`):

```typescript
// RED: book-formation rule removed
it('break (primary): checkForBooks patched to never score → tutorial stalls at book-formed', () => {
  const testGame = createTestGame(GoFishGame, {
    playerCount: 2,
    seed: 'go-fish-tutorial-pinned',
    tutorialSetup: true,
  });

  // Simulate removal of book-formation. player.bookCount is incremented ONLY
  // inside checkForBooks, so this patch is the sole change needed.
  testGame.game.checkForBooks = () => [];

  expect(() => {
    const result = simulateTutorial(testGame, GO_FISH_TUTORIAL, {
      scenario: () => [
        { action: 'ask', args: { target: 2, rank: '7' }, expectStep: 'turn-continuation' },
        { action: 'ask', args: { target: 2, rank: 'Q' } },
      ],
    });
    // book-formed.advanceWhen (bookCount > 0) never fires → stalls.
    assertTutorialCompletes(result);
  }).toThrow(/Tutorial/);
});
```

**How to write a green→red test for your game:**

1. Write the GREEN test first: full walkthrough, `assertTutorialCompletes` passes.
2. Identify the specific rule each teaching beat depends on (the predicate reads it from game state).
3. In a separate `it`, monkey-patch that rule to break the signal the predicate checks.
4. Assert that `simulateTutorial` or `assertTutorialCompletes` throws. The throw proves the tutorial is authored against real rule behavior — not a fiction.

### Auto-advance caveat in stepsVisited

Steps that auto-advance instantly (because their `advanceWhen` is already true when the pump runs) may not appear in `stepsVisited`. The go-fish `go-fish-tip` step is an example: the pump advances through it immediately after step 2 fires, so it is never the resting step when `recordCurrentStep()` snapshots. Do not assert `stepsVisited.toContain('go-fish-tip')` in the go-fish test; assert only steps that the learner rests on. (R-05 backlog — future improvement will provide per-advance granularity.)

---

## 4. Bot Teaching

### Move hints

Send the `hint` op to fetch a move suggestion from an ephemeral MCTS search. The host keeps the hint as teaching state and publishes it to that seat, where `HintOverlay` renders it as a highlight ring with a text bubble, cleared automatically after the next action on that seat or after an undo:

```typescript
// src/session/stateless-ops.ts
{ type: 'hint', seat }
```

The hint target is derived via the game's `hintTargetFromMove` hook in `GameDefinition.bot`. The hook receives the bot's suggested `BotMove` and returns an `ElementRef` (or `undefined` for a floating bubble):

```typescript
// Checkers: targets the destination square by notation
// ~/BoardSmithGames/checkers/src/rules/index.ts
hintTargetFromMove: (move) => {
  const dest = move.args.destination as { toNotation?: string } | undefined;
  return dest?.toNotation ? { notation: dest.toNotation } : undefined;
},

// Go Fish: targets the suggested rank card-group by name
// ~/BoardSmithGames/go-fish/src/rules/bot.ts
export function getGoFishHintTarget(move: BotMove): { name: string } | undefined {
  const rank = move.args?.rank;
  return rank ? { name: String(rank) } : undefined;
}
// wired in ~/BoardSmithGames/go-fish/src/rules/index.ts:
//   hintTargetFromMove: getGoFishHintTarget,
```

For the hint overlay to anchor to the right element, that element must carry `data-bs-el-name` (or `data-bs-el-notation` / `data-bs-el-id`) in the DOM. See [Section 7: Parity](#7-parity-checkers-vs-go-fish) for how this works in practice.

### bot-vs-bot demo

Send the `demoStart` op to enter demo mode: all seats are bot-controlled, and each move is announced (narration text broadcast) before it executes. `demoStop` ends it, and `demoControl` pauses, plays, steps one move forward or back, or changes the speed. `SnapshotSessionHost.handleOp` runs these three itself; `executeOp` never sees them:

```typescript
// src/session/stateless-ops.ts (HostOp)
{ type: 'demoStart', delay?: number }  // ms between announcement and execution, default 1200
{ type: 'demoStop' }
{ type: 'demoControl', control: 'pause' | 'play' | 'step' | 'back', delay?: number }
```

`delay` must be a whole number of milliseconds from 0 to 3,600,000, or the op is refused. `back` reaches only the last 20 demo moves.

The narration reads "Player N: actionName" (the host is not handed player names) and adds only destination-like args (`to`, `destination`, `target`, `square`, `cell`, `position`) rather than dumping JSON. Numeric args, such as element ids, are never shown. A string under one of those keys is shown as it is, to every seat, so a hidden-information game must not put a secret string there.

Internally, the demo loop asks for the next move with the read-only `botSuggest` op, sets the narration and broadcasts it, waits the delay, then makes that exact move with an `action` op, so the narrated move and the made move are always the same.

**Caveat — bot-seat gating:** The demo affordance requires a bot seat to be present. In the `boardsmith dev` host, the "Follow-active-seat" feature hands control of whichever seat is active to the dev window, removing that seat's bot presence. Driving a seat with Follow-active-seat therefore prevents the demo from running for that seat. This is a dev-host testing caveat, not a production limitation.

### Evaluation heatmap

The `heatmapToggle` op runs an ephemeral MCTS search and shades grid cells with move-quality scores:

```typescript
// src/session/stateless-ops.ts
{ type: 'heatmapToggle', seat, visible }
```

**The heatmap is BOARD-ONLY.** It shades grid cells via `data-bs-el-*` anchors. A gridless card game (like go-fish) has no board cells to shade — the heatmap entries would produce no visible highlights because there are no matching DOM elements. Do not attempt to use the heatmap for move quality visualization in card games; treat it as a grid-game feature only. A card-game move-quality visualization is a deferred future idea.

**Known cosmetic quirk:** The "Show move quality" toggle in the teaching UI is gated on `showHint` (bot present), not on board presence. This means the toggle currently appears for gridless games when the session is unlocked. This is a pre-existing substrate quirk to be fixed in a future release. For now, the toggle appears but the heatmap overlay renders nothing meaningful.

---

## 5. Action Help

Add a help text string to any action via the `.help(text)` builder:

```typescript
// src/engine/action/action-builder.ts
help(text: string): this {
  this.definition.help = text;
  return this;
}
```

This sets `ActionDefinition.help` (declared in `src/engine/action/types.ts`), which propagates through `buildActionMetadata` into `ActionMetadata.help`. The `ActionHelpPopover` component surfaces it as a "?" affordance — hovering or tapping shows the help text.

```typescript
// Real example from go-fish (src/rules/actions.ts) — the authored ASK_HELP_TEXT
Action.create('ask')
  .prompt('Ask another player for cards')
  .help('Ask an opponent for a rank you already hold. If they have it they give you all of them and you go again; if not, you draw from the pond (Go Fish!).')
  .chooseFrom(...)
```

**Action help is NOT gated by `teachingDisabled`.** It is always available — even when hint, heatmap, demo, and tutorial are locked out. The "Show action help" toggle in the controls menu is gated only on `hasActionHelp` (whether any available action carries a `help` string), not on the teaching lockout flag.

---

## 6. Host Teaching Lockout

### teachingDisabled

A host locks out the bot-driven teaching features for competitive or restricted sessions in two places, set once when the session is created:

```typescript
// src/session/snapshot-session-host.ts: the host adapters
new SnapshotSessionHost({ /* ... */ teachingDisabled: true });

// src/session/stateless-ops.ts: executeOp's hostOptions, never gameOptions
executeOp(definition, gameOptions, snapshot, pendingState, op, { teachingDisabled: true });
```

When it is on, each of these ops is refused with the message `"Teaching features are disabled for this session."`:

- `hint` — move hint
- `heatmapToggle` — evaluation heatmap
- `demoStart` — bot-vs-bot demo (refused by the host)

Creating a game in tutorial mode (`{ type: 'start', tutorial: true }`) is refused too. `exitTutorial` and per-action `.help()` text are **never** gated by `teachingDisabled`.

The UI reflects the lockout: the Teaching group in the controls menu is hidden when `teachingDisabled` is broadcast via game state.

### The --lock-teaching dev flag

Pass `--lock-teaching` to the dev server to verify your lockout behavior end-to-end:

```bash
boardsmith dev --lock-teaching
```

This sets `lockTeaching: true` in `DevOptions` (wired in `src/cli/commands/dev.ts`), which passes `teachingDisabled: true` to the session. A console message confirms the lockout:

```
Teaching lockout active (--lock-teaching): hint, heatmap, demo, and tutorial are disabled.
```

Use this during development to confirm your competitive sessions hide the right controls and surface the right errors.

---

## 7. Parity: Checkers vs Go Fish

This section shows how checkers (grid game) and go-fish (card game) implement the same teaching primitives using different anchor strategies. The central lesson is at the top; the worked examples follow.

### The parity lesson

Annotation overlays and hint rings anchor to DOM elements via `data-bs-el-*` attributes:

| Attribute | Set when |
|---|---|
| `data-bs-el-id` | element has an `id` |
| `data-bs-el-notation` | element has a `notation` |
| `data-bs-el-name` | element has a `name` |

The overlay resolution module (`src/ui/components/helpers/overlay-utils.ts`, `buildSelector`) resolves these in `id > notation > name` precedence — matching `matchesRef` in `useBoardInteraction`.

**AutoUI renderers emit `data-bs-el-*` automatically** via `useSelectable`/`anchorAttrs` inside `CardRenderer`, `GridBoardRenderer`, and related AutoUI components. You get anchoring for free.

**A custom UI must emit `data-bs-el-*` itself** or overlays and hint rings will float unanchored. The `anchorAttrs` helper from `boardsmith/ui` produces the correct attribute record:

```typescript
// src/ui/composables/useBoardInteraction.ts
export function anchorAttrs(ref: ElementRef): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (ref.id !== undefined) attrs['data-bs-el-id'] = String(ref.id);
  if (ref.notation !== undefined) attrs['data-bs-el-notation'] = String(ref.notation);
  if (ref.name !== undefined) attrs['data-bs-el-name'] = String(ref.name);
  return attrs;
}
```

Spread it with `v-bind` on the element's root node in your custom Vue component.

### Axis 1: Tutorial definition

Both games anchor tutorial annotations to game elements, but via different ref fields:

**Checkers** — board squares carry `notation`; pieces have a `name` but no `notation`. The checkers tutorial gates the piece selection by `name` and the destination annotation by `notation`:

```typescript
// ~/BoardSmithGames/checkers/src/rules/tutorial.ts — Step 2
{
  id: 'execute-capture',
  suppressAutoFill: true,
  gate: {
    action: 'move',
    selections: {
      piece: { name: TUTORIAL_PIECE_NAME },  // 'tutorial-p1'
    },
  },
  content: [
    {
      text: 'Select your piece.',
      target: { kind: 'element', ref: { name: TUTORIAL_PIECE_NAME } },
    },
    {
      text: `Jump to ${TUTORIAL_LAND1_NOTATION} to capture!`,
      target: { kind: 'element', ref: { notation: TUTORIAL_LAND1_NOTATION } },  // 'd4'
    },
  ],
}
```

**Go Fish** — cards are named by their rank+suit (e.g. `'7H'`). The go-fish tutorial anchors the annotation to a specific card by name:

```typescript
// ~/BoardSmithGames/go-fish/src/rules/tutorial.ts — Step 1
{
  id: 'ask-for-rank',
  suppressAutoFill: true,
  gate: {
    action: 'ask',
    selections: {
      target: { value: 2 },   // opponent at seat 2 — playerChoices delivers the seat, matched via the { value } primitive branch
      rank: { value: '7' },   // rank '7' as primitive string — matched via the { value } primitive branch
    },
  },
  content: [
    {
      text: 'Ask your opponent for a rank you hold. Select a 7 and ask your opponent!',
      target: { kind: 'element', ref: { name: '7H' } },
      placement: 'top',
    },
  ],
}
```

### Axis 2: Overlay anchoring

**Checkers** uses `GridBoardRenderer` (AutoUI). Grid squares emit `data-bs-el-notation` automatically via `cellAttrs` in the AutoUI renderer — no custom code required.

**Go Fish** uses a custom `GameTable.vue`. It must emit `anchorAttrs` explicitly. The go-fish custom UI spreads `anchorAttrs` on both individual cards and the rank card-group (the clickable group the learner interacts with to select a rank):

```vue
<!-- ~/BoardSmithGames/go-fish/src/ui/components/GameTable.vue, which imports anchorAttrs from 'boardsmith/ui' -->
<template>
  <!-- rank card-group: hint ring anchors here via { name: rank } -->
  <div
    v-for="[rank, cards] of myCardsByRank"
    class="card-group"
    v-bind="anchorAttrs({ name: rank })"
    @click="handleCardClick(rank)"
  >
    <!-- individual card: annotation ring anchors here via { id, name: rank+suit } -->
    <div
      v-for="card in cards"
      class="card"
      v-bind="anchorAttrs({ id: card.id, name: `${card.rank}${card.suit}` })"
    >
      <!-- card content -->
    </div>
  </div>
</template>
```

The rank group carries `data-bs-el-name` with the rank string (e.g. `'7'`). The hint target from `getGoFishHintTarget` returns `{ name: rank }`, so `buildSelector` resolves to `[data-bs-el-name="7"]` — matching the rank group's node. Without this `v-bind`, the hint ring floats in the center of the screen with no visual anchor.

### Axis 3: Hint target

Both games implement `hintTargetFromMove` in their `GameDefinition.bot` block. The hook returns an `ElementRef` that the hint overlay uses to anchor its ring:

| Game | Hook return | Anchors to |
|---|---|---|
| Checkers | `{ notation: dest.toNotation }` | destination square (e.g. `d4`) |
| Go Fish | `{ name: String(rank) }` | rank card-group (e.g. rank `'7'`) |

```typescript
// Checkers: ~/BoardSmithGames/checkers/src/rules/index.ts
hintTargetFromMove: (move) => {
  const dest = move.args.destination as { toNotation?: string } | undefined;
  return dest?.toNotation ? { notation: dest.toNotation } : undefined;
},

// Go Fish: ~/BoardSmithGames/go-fish/src/rules/bot.ts (wired via index.ts)
export function getGoFishHintTarget(move: BotMove): { name: string } | undefined {
  const rank = move.args?.rank;
  return rank ? { name: String(rank) } : undefined;
}
```

For the checkers hint to work, the destination square must carry `data-bs-el-notation`. `GridBoardRenderer` emits this automatically. For the go-fish hint to work, the rank card-group must carry `data-bs-el-name`. The custom `GameTable.vue` emits this via `v-bind="anchorAttrs({ name: rank })"`.

### CI tests for both games

Both tutorials are verified by CI tests that walk the full tutorial and assert `assertTutorialCompletes`:

- `~/BoardSmithGames/checkers/tests/tutorial.test.ts` — walks capture-tip → execute-capture → multi-jump-continue → confirm-turn; includes a green→red break (mandatory-capture rule removed).
- `~/BoardSmithGames/go-fish/tests/tutorial.test.ts` — walks ask-for-rank → turn-continuation → book-formed via two seat-1 asks; includes green→red breaks (book-formation removed; turn continuation disabled).

### Summary: anchoring rules for new games

| Game type | How to anchor overlays/hints | Who emits the attributes |
|---|---|---|
| Grid game using AutoUI | Annotate by `{ notation }` on squares, `{ name }` on pieces | AutoUI `GridBoardRenderer` — automatic |
| Card game using AutoUI | Annotate by `{ name }` on cards | AutoUI `CardRenderer` — automatic |
| Any game with a custom UI | Spread `v-bind="anchorAttrs({ id, name, notation })"` on each interactive element | **Your custom UI — manual, required** |

If you have a custom UI and skip `anchorAttrs`, annotation rings and hint bubbles will render without a visual anchor — they will float rather than pointing at the right element. This is the lesson from the go-fish v4.2 work: AutoUI gets it for free; custom UIs must opt in.
