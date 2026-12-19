# Dice Aspect

**Documentation:** Read `node_modules/boardsmith/docs/dice-and-scoring.md` before using this template.

## Element Setup (game.ts)

<!-- typecheck: game src/rules/game.ts -->
```typescript
import { Game, Die, type GameOptions } from 'boardsmith';
import { DicePool, MyPlayer } from './elements.js';

export class MyGame extends Game<MyGame, MyPlayer> {
  // Tells the engine to construct each player as a MyPlayer
  static PlayerClass = MyPlayer;

  dicePool!: DicePool;

  // HMR-SAFE: Use a getter to access dice, not a stored array
  // WRONG: dice: Die[] = [];  // Won't survive hot reload!
  // CORRECT: Query the element tree each time
  get dice(): Die[] {
    return this.dicePool?.all(Die) ?? [];
  }

  constructor(options: GameOptions) {
    super(options);

    this.registerElements([DicePool, Die]);

    // Create dice pool and dice
    this.dicePool = this.create(DicePool, 'dice-pool');
    this.dicePool.createMany(2, Die, 'd6', { sides: 6 });
  }
}
```

## Elements (elements.ts)

<!-- typecheck: game src/rules/elements.ts -->
```typescript
import { Space, Player } from 'boardsmith';
import type { MyGame } from './game.js';

export class DicePool extends Space<MyGame, MyPlayer> {}

export class MyPlayer extends Player {
  score: number = 0;
}
```

## Roll Action Pattern (actions.ts)

<!-- typecheck: game src/rules/actions.ts -->
```typescript
import { Action, Die, type ActionDefinition } from 'boardsmith';
import type { MyGame } from './game.js';

export function createRollAction(): ActionDefinition {
  return Action.create<MyGame>('roll')
    .prompt('Roll the dice')
    .execute((args, ctx) => {
      let total = 0;
      for (const die of ctx.game.dicePool.all(Die)) {
        total += die.roll();  // Returns value AND triggers animation
      }

      ctx.game.message(`${ctx.player.name} rolled ${total}!`);
      return { success: true };
    });
}
```

## Custom UI Component (GameTable.vue)

```vue
<script setup lang="ts">
import { computed } from 'vue';
import type { DieSides } from 'boardsmith';
import {
  findElements,
  getPlayerAttribute,
  type BaseElementAttributes,
  type GameViewElement,
  type TableBoardProps,
} from 'boardsmith/ui';
// Die3D has its own entry point, so only a game that rolls dice installs `three`
import { Die3D } from 'boardsmith/ui/dice';

const props = defineProps<TableBoardProps>();

// The attributes a Die element carries in the game view
interface DieAttributes extends BaseElementAttributes {
  sides?: DieSides;
  value?: number;
  rollCount?: number;
}

// findElements searches the entire tree recursively
const dice = computed(() => {
  if (!props.gameView) return [];
  return findElements(props.gameView, { className: 'Die' }) as GameViewElement<DieAttributes>[];
});

// Access custom player attributes from the element tree
// NOTE: gameView.players is for display only (names, basic info)
// For custom attributes, use getPlayerAttribute() which searches the element tree
const myScore = computed(() => getPlayerAttribute(props.gameView, props.playerSeat, 'score', 0));

// The game is over when the flow completes. GameShell then draws its game-over
// card, with the winners, over this board; to draw your own ending instead, see
// "The End of the Game" in node_modules/boardsmith/docs/custom-ui-guide.md. During time travel
// flowState is null, so this is false.
const isGameOver = computed(() => props.state?.flowState?.complete === true);

// Check if roll action is available
const canRoll = computed(() => props.availableActions.includes('roll'));

// Roll takes no input, so start() runs it at once
function handleRoll() {
  props.actionController.start('roll');
}
</script>

<template>
  <div class="game-board">
    <div class="dice-area">
      <!-- CORRECT: Die3D always renders, with safe defaults via ?? -->
      <!-- WRONG: <Die3D v-if="die" ... /> hides die when not found -->
      <Die3D
        v-for="(die, index) in dice"
        :key="die?.id ?? `die-${index}`"
        :sides="die?.attributes?.sides ?? 6"
        :value="die?.attributes?.value ?? 1"
        :roll-count="die?.attributes?.rollCount ?? 0"
        :die-id="die?.id ?? `die-${index}`"
        :size="80"
      />
      <!-- Fallback if no dice found (still shows something) -->
      <Die3D
        v-if="dice.length === 0"
        :sides="6"
        :value="1"
        :roll-count="0"
        die-id="placeholder"
        :size="80"
      />
    </div>

    <button
      v-if="canRoll && isMyTurn"
      @click="handleRoll"
      class="roll-button"
    >
      Roll Dice
    </button>

    <p v-if="!isMyTurn && !isGameOver" class="waiting">Waiting for other player...</p>
  </div>
</template>

<style scoped>
.game-board {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px;
  gap: 20px;
}

.dice-area {
  display: flex;
  gap: 16px;
  justify-content: center;
  min-height: 100px;
}

.roll-button {
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  border: none;
  padding: 12px 32px;
  border-radius: 8px;
  font-weight: bold;
  font-size: 1.1rem;
  cursor: pointer;
}

.roll-button:hover {
  transform: scale(1.05);
}

.waiting {
  color: var(--bsg-ink-2);
}
</style>
```

## Key Rules

1. **Always use `die.roll()`** - Returns value AND triggers animation. Never use `Math.random()`.
2. **Use `findElements()`** - Searches entire tree recursively to find nested elements.
3. **No `v-if` on Die3D** - Always render with `??` fallbacks.
4. **Pass `:roll-count`** - Required for animation to work.
5. **Use `actionController.start('roll')`** - Roll takes no input, so it runs at once.
6. **HMR-safe element access** - Use getters (`get dice()`) not stored arrays (`dice: Die[] = []`).
7. **Player attributes** - Use `getPlayerAttribute()` to access custom player properties from the element tree.
