# BoardSmith Architecture

This document provides an overview of the BoardSmith package architecture and how the components fit together.

> **The one architectural fact to know first: BoardSmith is state-authoritative,
> not event-sourced.** The snapshot — the whole element tree, flow position,
> sequence counter and RNG position — is the source of truth. `actionHistory`
> exists for undo bookkeeping and diagnostics, and is
> **never replayed to rebuild state**. Undo and time-travel restore a per-action
> checkpoint directly. See [State Authority](#state-authority) below, and
> [state-size.md](./state-size.md) for the cost that follows from it.

## Package Dependency Graph

```
                              ┌─────────────────┐
                              │  eslint-plugin  │  (consumed by cli)
                              └─────────────────┘
                               Sandbox security rules — single source of truth
                               (no-network, no-filesystem, no-timers,
                                no-nondeterministic, no-eval). `boardsmith lint`
                                and `boardsmith validate` run these across all of src/.

┌─────────────────────────────────────────────────────────────────────────────┐
│                                                                             │
│  ┌─────────┐                                                                │
│  │ engine  │  Core game framework                                           │
│  └────┬────┘  - Element system (Game, Piece, Card, Deck, etc.)              │
│       │       - Action system (builder pattern, selections)                 │
│       │       - Flow system (phases, turns, loops)                          │
│       │       - Snapshots + per-action checkpoints (state-authoritative)    │
│       │                                                                     │
│       ▼                                                                     │
│  ┌─────────┐                                                                │
│  │ runtime │  Game execution                                                │
│  └────┬────┘  - GameRunner (start, performAction, fromSnapshot)             │
│       │       - Action history + checkpoint retention                       │
│       │       - State snapshots (restored whole, never replayed)            │
│       │                                                                     │
│       ├──────────────────┬──────────────────┐                               │
│       ▼                  ▼                  ▼                               │
│  ┌─────────┐        ┌─────────┐        ┌─────────┐                          │
│  │   bot   │        │ session │        │ testing │                          │
│  └────┬────┘        └────┬────┘        └─────────┘                          │
│       │                  │              - Test fixtures                     │
│  MCTS bot                │              - Assertions                        │
│  - createBot()           │              - Random simulation                 │
│  - Difficulty presets    │              - Debug utilities                   │
│       │                  │              - Headless sessions                 │
│       ▼                  │                                                  │
│  ┌────────────┐          │  Game session management                         │
│  │ bot-trainer│          │  - SnapshotSessionHost (handleOp, bots)          │
│  └────────────┘          │  - executeOp (one op, from a snapshot)           │
│  - Weight evolution of   │                                                  │
│    the game's objectives │  - persist / record / push adapters              │
│  - Benchmarking          │  - Game option selection                         │
│                          │                                                  │
│                          ├──────────────────┐                              │
│                          ▼                  ▼                              │
│                     ┌─────────┐        ┌─────────┐                         │
│                     │   cli   │        │ client  │  Dev-host driver        │
│                     └─────────┘        └────┬────┘  - createDevHostClient  │
│                     - init                  │       - audioService         │
│                     - dev                   │       - state types          │
│                     - build                 │                              │
│                     - test          GameShell runs in an iframe of a host  │
│                     - validate      PROVIDED BY THE DEPLOYMENT PLATFORM     │
│                     - publish       and talks to it by postMessage —        │
│                     - evolve-bot-   BoardSmith ships no server or worker   │
│                       weights       module (see Runtime Isolation below).  │
│                                             │                              │
│                                             ▼                              │
│                                        ┌─────────┐                         │
│                                        │   ui    │  Vue 3 components       │
│                                        └─────────┘  - GameShell, ActionPanel│
│                                                     - AutoUI, Die3D        │
│                                                     - 20+ composables      │
│                                                     - Animation system     │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Data Flow

### 1. Game Definition → Execution

```
Game Class (rules/game.ts)
    │
    ▼
GameRunner.start()
    │
    ├─► Flow engine executes game flow
    │   - Phases, turns, action steps
    │
    └─► Actions become available
        - Condition checks
        - Selection validation
```

### 2. Action Execution

```
UI Click / Bot Decision
    │
    ▼
actionController.start(name, { args })
    │
    ▼
GameShell ──► postMessage ───────────────► Host (deployment platform)
    │                                           │
    │                                           ▼
    │                                    SnapshotSessionHost.handleOp()
    │                                           │
    │                                           ▼
    │                                    executeOp(): rebuild a GameRunner
    │                                    from the stored snapshot
    │                                           │
    │                                           ▼
    │                                    GameRunner.performAction()
    │                                           │
    │                                           ▼
    │                                    ActionExecutor.execute()
    │                                           │
    │                                           ▼
    │                                    Element tree mutated in place
    │                                    (card.putInto(hand), player.score += 1)
    │                                           │
    │                                           ▼
    │                                    Action recorded + checkpoint captured
    │                                           │
    ◄───────────────────────────────────────────┘
    │                                    State broadcast
    ▼
UI updates via gameView
```

The action's `execute` handler mutates the tree directly — there is no
generated command layer in between, and nothing here is what state is later
rebuilt from. What gets persisted is the resulting state (see State Authority
below).

### 3. State Serialization

```
Game Instance (runtime)
    │
    ├─► serialize() ──► GameStateSnapshot (JSON)
    │                        │
    │                        ├─► Storage adapter ──► Database/KV
    │                        │
    │                        └─► Broadcast ──► All connected clients
    │
    └─► playerView(player) ──► PlayerGameState
                                    │
                                    └─► Filtered view for specific player
                                        (hidden cards, fog of war, etc.)
```

## Key Patterns

### State Authority

**The snapshot is the source of truth. `actionHistory` exists for undo
bookkeeping and diagnostics, and is never replayed to rebuild state.**
BoardSmith is state-authoritative, not event-sourced — if you are
designing around an authoritative event log, audit trail, spectator replay, or
incremental reconstruction, the engine does not work that way.

A `GameStateSnapshot` carries the whole state: the serialized element tree, the
flow position, the element-sequence counter, and the RNG's internal position.
`GameRunner.fromSnapshot` loads all of it directly and re-runs nothing.

```typescript
// Restore: state in, state out. No replay, no start(), no re-running actions.
GameRunner.fromSnapshot(snapshot, GameClass) → the game, exactly as it was
```

Replay is not merely unused — it is *unsound* here. Selection-step and pending
mutations (`Piece.putInto` inside a completed pending action) are not recorded
in the action history, so replaying an action history loses them and
mis-positions the flow. That crashed real games, and is why `fromSnapshot`
deliberately does not call `start()` or re-run `actionHistory`.

Time-travel — undo, rewind, `debugStateAt` — is likewise restore, not
replay. The runner captures a per-action **checkpoint** (the tree plus flow
position, sequence and RNG state) into `snapshot.actionCheckpoints`, and those
calls restore the checkpoint at the target action count directly. Only the
newest checkpoint keeps its whole tree; each older one keeps the elements
that differ from the tree after it, and a restore rebuilds its tree from the
newest and refuses one that does not match the fingerprint it was stored
with (#1939).

A seat's undo in a simultaneous step declared `seatUndo: true` (#1526) is a
restore too, of a part of the game rather than the whole: the seat's own
`Player`, saved before each of its actions, is put back in the live tree, and
every other seat's state stays as it is. The engine checks each action as it is
taken and lets the seat take back only one that changed nothing outside its own
`Player`, or, for an action declared `.seatUndoable()` (#1787), the board
elements it changed, saved one by one and put back until another seat's action
changes or picks one. So the other seats' later actions are never re-run, and the undo is
appended to the history (`kind: 'seatUndo'`) rather than cutting it back. Such
a step keeps no checkpoint behind the newest one.

```typescript
snapshot.actionCheckpoints  // { baseIndex, older[], head } — a RETAINED WINDOW,
                            // not the whole history
```

The cost follows directly from that: a saved game is the tree **plus what each
retained action changed**. A hosted table retains only the current turn (back
to the oldest point any seat's undo restores), so its saved size does not grow
with the action count; `boardsmith dev` retains every action for time travel
(the `fullHistory` host option). `checkpoints: { max }` on the game definition caps either; an
undo reaching past the retained window is refused with a message naming the
policy.
See **[state-size.md](./state-size.md)** — a reader who assumes replay will not
understand why saved size grows with the actions retained.

### Visibility Control

Every game element — `Piece` and `Space` alike — carries the element-level
visibility API, because it lives on `GameElement`:

```typescript
card.hideFromAll();           // Hidden from everyone
card.addVisibleTo(player);    // Add a player to the visibility list
card.showOnlyTo(player);      // Visible ONLY to that player

room.showOnlyTo(occupant);    // A Space can say who may see THE SPACE ITSELF
```

A `Space` also has the ZONE half, which governs its CONTENTS rather than the
space: `contentsHidden()`, `addZoneVisibleTo()`, `hideContentsFrom()`. For one
seat, the later of `addZoneVisibleTo()` and `hideContentsFrom()` wins. The two
halves are independent — hiding a room from a seat does not hide what is in it,
and hiding a room's contents does not hide the room.

The `playerView()` method filters state based on these visibility rules.

### Platform Adapters

Every host runs a game the same way: a `SnapshotSessionHost`
(`src/session/snapshot-session-host.ts`) holds the game's snapshot and runs
each op through the pure `executeOp` (`src/session/stateless-ops.ts`), which
rebuilds the game from that snapshot, runs the op and answers with the new
snapshot and every seat's view. The `boardsmith dev` host,
`createHeadlessSession` and ShufflewickPub all run it.

The host does no I/O of its own. The deployment platform hands it adapters
(`SnapshotSessionAdapters`): `executeOp` (in process, or over a wire to an
isolated executor), `persist` for the durable state, and `record` and `push`
for the views it publishes. BoardSmith ships the interfaces only; concrete
storage and transport are supplied by the platform that hosts the session (see
Runtime Isolation below).

```
┌─────────────────────────────────────────────────────┐
│                SnapshotSessionHost                  │
│        (snapshot, pending selections, bots)         │
│                                                     │
│  ┌───────────┐  ┌───────────┐  ┌─────────────────┐  │
│  │ executeOp │  │  persist  │  │  record / push  │  │
│  └─────┬─────┘  └─────┬─────┘  └────────┬────────┘  │
└────────┼──────────────┼─────────────────┼───────────┘
         │              │                 │
         ▼              ▼                 ▼
   Rules, run in   Storage supplied  Transport supplied
   process or in   by the host       by the host (e.g.
   an executor     (e.g. KV)         WebSocket fan-out)
```

### The `boardsmith dev` rules worker (#885)

`boardsmith dev` bundles the author's rules with the engine, and bundles them
again on every save. Node never unloads an ES module, so importing each new
bundle into the CLI process kept every old one alive: about 2 MB per save on
Hex, gigabytes over a long session. So the dev host never imports a rules
bundle. Each bundle runs in its own `worker_threads` worker, and a reload
throws the old worker away, which frees its whole heap.

**A worker thread, not a child process.** The table host already calls its
rules one op at a time, asynchronously, with the snapshot in and the result
out: exactly the `executeOp` adapter above, which the platform also runs over
a wire. Bots run inside `executeOp`, so MCTS runs in the worker too, off the
thread that serves the pages. A worker starts in milliseconds, `terminate()`
stops even a rule stuck in a loop, and a rule's `process.exit()` ends only its
worker. A child process would add a Node start-up per reload and isolate
nothing a worker does not. The world's run-long lock (#1040) is held by the
dev process, not the worker, so a world whose worker stops on its own is still
refused to a second `boardsmith dev`.

**Busy rules are a busy dev host (#609).** The smoke walk counts time only
while `boardsmith dev` answers `/__boardsmith-alive`. With the rules in a
worker, the host's own thread would answer while the rules are still busy, as
a loaded machine keeps them, and the walk would time out a game that was only
slow. So the host answers once every rules worker has answered a message sent
behind whatever it was already doing (`rulesAnswered`); a worker that stops
counts as having answered, and rules that never finish freeze the walk's
clock, which it reports after a minute.

**Where a crash happened.** The worker starts from a two-line bootstrap that
turns source maps on and then imports the bundle, which carries an inline map,
so a rule's error names the author's file and line. Not `execArgv:
['--enable-source-maps']`: passing `execArgv` makes Node check every flag the
dev process runs with, and it refuses V8 flags such as
`--max-old-space-size`. The bootstrap rethrows a failed import as an uncaught
error, so rules that throw while loading stop the worker even under
`--unhandled-rejections=none`. Only an error the worker did not catch, a crash
in the rules as they load or run, keeps its stack (a `RulesError` on the
host); the terminal prints it, and a page is only ever sent the message. What
the worker catches is an answer, including BoardSmith's own refusals (no
`gameDefinition`, `gameOptions` declared in it, a world the edit cannot run),
so it crosses as its message alone and shows no BoardSmith stack (#240).

**What crosses the boundary.** Only plain data, so nothing from the bundle
ever enters the host's module graph. Every answer the worker hands back is
encoded as the wire's JSON (`toWireJson`, `wire-json.ts`, the encoder every
dev socket send uses), so the host holds exactly what a page would receive: a
game element in a choice is its `toJSON`, as it is in production, and never a
live object that structured clone refuses. That costs an encode and a parse
per op, including the op's snapshot; parity with the wire is worth it.

- **Table road** (`dev-table-runtime.ts`, `table-rules-worker.ts`): the worker
  holds the `gameDefinition`, `executeOp` and the reload step
  (`reloadTableRules`). It answers once with the definition's facts the host
  reads (game type, display name, seat range, presets, player options, colour
  palette, persistence, declared game options), then takes `executeOp` and
  `carry` calls: the op, the snapshot and the pending selections in, the
  op's result out. The session, the lobby, the sockets and the timers stay in
  the host.
- **World road** (`dev-world.ts`, `world-rules-worker.ts`): the worker holds
  the whole world: the store, `LocalWorldHost`, its resident tree and its
  clock. The host keeps the sockets and the reload queue. It sends each page's
  message and departure, and which pages are open (the world host's
  `isOpen`); the worker sends back the frames for each page, and hands the
  work it starts itself (an alarm, a departure's grace) to the reload queue,
  which tells it when to run that work (#387). Because the clock lives with
  the world, `openWorldRun` takes no clock: a world's time is the worker's.

**A reload, on either road:** bundle the edit, start a new worker on it and
wait for it to load and check the rules (a rules module with no
`gameDefinition`, or one that throws while loading, fails here). A failure
stops the new worker and leaves the old one running, exactly as a bundle that
does not build does. Then the state moves the way it always has: a table's
snapshot is carried onto the new worker's rules (`carry`); a world is closed
in the old worker and opened in the new one, and reopened in the old one if
the new rules refuse it (#381). Only then is the old worker stopped, after
any call still running on it has answered.

A worker that stops on its own (a rule calls `process.exit()`, or throws from
a timer) is reported in the terminal, every call still waiting on it rejects
with the reason, and every later call says the rules stopped and that saving a
rules file or restarting `boardsmith dev` starts them again. The next save does
start them again, on either road: a table carries the snapshot its host still
holds onto the new worker, and a world, whose worker took its open world with
it, is opened in the new worker from its last checkpoint. A world's frames for
its pages cross as JSON, the form the wire takes, because a view can hold
values the world's read-only projection answered, which structured clone
refuses.

The one-shot commands (`simulate`, `validate`, `build`, `add-ui`,
`evolve-bot-weights`) still import their bundle once into their own process:
they load it once and exit, so nothing builds up.

## Package Responsibilities

| Package | Responsibility | Key Exports |
|---------|---------------|-------------|
| `engine` | Game rules framework | `Game`, `Action`, `Flow`, elements |
| `runtime` | Game execution | `GameRunner` |
| `session` | Session management | `SnapshotSessionHost`, `executeOp` |
| `client` | Dev-host driver, audio, touch controls, state types | `createDevHostClient`, `audioService`, `createTouchDpad`, `createTouchActionButton`, `GameState` |
| `ui` | Vue components | `GameShell`, composables |
| `bot` | MCTS bot | `createBot`, `MCTSBot` |
| `bot-trainer` | Bot weight evolution, behind `boardsmith evolve-bot-weights` | None: it is not a public subpath |
| `cli` | Dev tools | Commands (init, dev, build, etc.) |
| `testing` | Test utilities | `createTestGame`, `createHeadlessSession`, assertions |
| `sim` | Balance simulator policies | `random`, `greedy`, `mcts` |
| `eslint-plugin` | Linting rules | Sandbox security rules |

## Element Residency: Snapshot Mode vs World Mode

Every flow above assumes **snapshot mode** — the whole element tree resident,
serialized whole and restored whole. That is what every published board game
uses.

The engine also has **world mode** (contract r17) for worlds too large to hold
in memory: `GameOptions.worldMode`, `definePartition`, `adoptSubtree`, `evictSubtree`,
`takeTouchedPartitions`, `partitionBaseline`. Only the named partitions are
resident, the rest are absent from the tree, and the engine reports which
partitions a move dirtied so the platform can checkpoint just those. See
[Core Concepts — Snapshot Mode and World Mode](./core-concepts.md#snapshot-mode-and-world-mode).

## Runtime Isolation & the "Sandbox"

BoardSmith is a game *engine*, not a hosting runtime. It does not — and is not
meant to — isolate game code from its host process: a game definition is an
ordinary JS module, so anything it can reach in-process, it can call. There is
no in-engine network/CPU/filesystem confinement, and there should not be one
masquerading as a security boundary (a regex code-scan or an in-process
operation counter is trivially bypassable and would give a false sense of
safety).

The two layers that *do* provide safety have distinct, non-overlapping jobs:

- **Runtime isolation is the deployment host's responsibility.** A host that
  runs untrusted, author-uploaded bundles must execute each one in a real
  isolate — e.g. a per-request V8 isolate / dynamic worker with network egress
  disabled, no ambient bindings/secrets, and a CPU-time ceiling. That isolate,
  not the engine, is what contains a malicious or runaway game. (ShufflewickPub's
  `executor` worker is the reference implementation.)
- **The eslint-plugin guardrails are the author-time advisory layer.** The
  `boardsmith` ESLint rules (no-network, no-filesystem, no-timers,
  no-nondeterministic, no-eval), run across all of `src/` by `boardsmith lint`
  and `boardsmith validate`, steer authors away from APIs that the real sandbox
  forbids and that break deterministic replay/undo/MCTS. They are a lint, not an
  enforcement boundary, and are correct as such.
- **The module-state check is what lets a host reuse a loaded bundle.** Building
  `rules.js` (`boardsmith build`, `validate` and `publish`) refuses it when any
  file in it, the engine's included, changes state kept at module level after
  load: a reassigned top-level `let`, or a top-level `Map`, `Set`, array or object
  changed from inside a function. A `const` built at load and never changed is
  fine, and so is a module-level `const` `WeakMap` or `WeakSet` keyed by the game
  or an element, since a table reaches only its own entries. There is no opt-out.
  Every table and world manifest says so with `"moduleState": "none"`, which tells
  a host it may load that `rules.js` once and run many tables of the game with it;
  a manifest without it must be loaded afresh for every op. Like the lint, it reads
  the code and can be fooled (state held in a closure, or a mutation through an
  alias), so it catches mistakes, not a determined author. `boardsmith validate`
  (and so `boardsmith verify`) backs it with a behaviour check for a table game:
  it plays three seeded games, each in a freshly loaded copy of `rules.js`, then
  the same moves taking turns in one copy, and fails on the first move whose
  state or any seat's view differs, naming the game and the move. That catches a
  leak the source check cannot see, wherever the games' moves reach it.

## See Also

- [Getting Started](./getting-started.md) - Quick start guide
- [Core Concepts](./core-concepts.md) - Element system, actions, flow
- [Common Patterns](./common-patterns.md) - Reusable game patterns
