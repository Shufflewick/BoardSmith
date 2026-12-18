# boardsmith/runtime

> Game runner and serialization utilities.

## When to Use

Import from `boardsmith/runtime` when you need low-level game execution, state snapshots, or replay functionality. This package is used internally by both client and server packages.

## Usage

<!-- typecheck: game src/imports.ts -->
```typescript
import {
  GameRunner,
  createSnapshot,
  createPlayerView,
} from 'boardsmith/runtime';
```

## Exports

### Game Runner

- `GameRunner` - Execute game instances with action handling

### State Snapshots

- `createSnapshot()` - Create a full game state snapshot
- `createSeatSnapshot()` - Create one seat's redacted snapshot, with no action history
- `createPlayerView()` - Create player-specific state view

### Types

- `GameRunnerOptions` - Runner configuration
- `ActionExecutionResult` - Action execution result
- `GameStateSnapshot` - Full game state snapshot
- `PlayerStateView` - Player-specific view

## Examples

The runner examples construct `MyGame`, a game class like this one. A real game also registers its elements, actions and flow; [Getting Started](../getting-started.md) builds one.

<!-- typecheck: game src/game.ts -->
```typescript
import { Game } from 'boardsmith';

export class MyGame extends Game<MyGame> {}
```

### Using GameRunner

<!-- typecheck: game src/run.ts -->
```typescript
import { GameRunner } from 'boardsmith/runtime';
import { MyGame } from './game.js';

// Create a game runner
const runner = new GameRunner({
  GameClass: MyGame,
  gameType: 'my-game',
  gameOptions: {
    playerCount: 2,
    playerNames: ['Alice', 'Bob'],
  },
});

// Get current state
const snapshot = runner.getSnapshot();
console.log('Current player:', runner.getFlowState()?.currentPlayer);

// Perform an action (actionName, player, args) -- player seats are 1-indexed
const result = runner.performAction('move', 1, { from: 'a1', to: 'b2' });

if (result.success) {
  console.log('Move executed');
  console.log('New flow state:', result.flowState);
} else {
  console.error('Move failed:', result.error);
}
```

### Creating Player Views

<!-- typecheck: game src/views.ts -->
```typescript
import type { Game } from 'boardsmith';
import { createSnapshot, createPlayerView } from 'boardsmith/runtime';

export function views(game: Game) {
  // Create full snapshot (includes all hidden information)
  const fullSnapshot = createSnapshot(game, 'my-game');

  // Create view for specific player (respects visibility) -- seats are 1-indexed
  const player1View = createPlayerView(game, 1);
  // Player 1 can see their own hand but not opponent's

  // Views hide information the player shouldn't see
  console.log(player1View.state);
  // Cards in opponent's hand show as { type: 'card', faceDown: true }

  return { fullSnapshot, player1View };
}
```

These two work from a bare `Game`. With a `GameRunner`, use
`runner.getSnapshot()`, `runner.getPlayerView(seat)` and
`runner.getAllPlayerViews()` instead.

### Runner with Action History

<!-- typecheck: game src/history.ts -->
```typescript
import { GameRunner } from 'boardsmith/runtime';
import { MyGame } from './game.js';

const runner = new GameRunner({
  GameClass: MyGame,
  gameType: 'my-game',
  gameOptions: {
    playerCount: 2,
    playerNames: ['Alice', 'Bob'],
    seed: 'deterministic-seed',
  },
});

// Perform a series of actions (actionName, player, args) -- player seats are 1-indexed
runner.performAction('draw', 1, {});
runner.performAction('play', 1, { card: 'card-1' });
runner.performAction('draw', 2, {});

// The action count, entries dropped by `checkpoints: { actionHistory: 'undo' }` included
console.log(`${runner.actionCount} actions played`);

// Capture the current state as a snapshot
const snapshot = runner.getSnapshot();
console.log('Current flow state:', runner.getFlowState());
```

## See Also

- [boardsmith/session](./session.md) - Higher-level session management
- [boardsmith](./index.md) - Core game engine
