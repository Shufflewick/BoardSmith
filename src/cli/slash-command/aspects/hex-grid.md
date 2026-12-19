# Hex Grid Aspect

**Documentation:** Read `node_modules/boardsmith/docs/core-concepts.md` (Grid, Piece sections) and `node_modules/boardsmith/docs/ui-components.md` (useHexGrid) before using this template.

## Element Setup (game.ts)

<!-- typecheck: game src/rules/game.ts -->
```typescript
import { Game, type GameOptions } from 'boardsmith';
import { Board, Cell, Stone, MyPlayer } from './elements.js';

export class MyGame extends Game<MyGame, MyPlayer> {
  // Tells the engine to construct each player as a MyPlayer
  static PlayerClass = MyPlayer;

  board!: Board;

  constructor(options: GameOptions) {
    super(options);

    const boardSize = 7;  // Adjust as needed

    this.registerElements([Board, Cell, Stone]);

    // Create hex board
    this.board = this.create(Board, 'board', { boardSize });
    this.board.contentsVisible();

    // Create hex cells (axial coordinates)
    for (let r = 0; r < boardSize; r++) {
      for (let q = 0; q < boardSize; q++) {
        this.board.create(Cell, `cell-${q}-${r}`, { q, r });
      }
    }
  }
}
```

## Elements (elements.ts)

<!-- typecheck: game src/rules/elements.ts -->
```typescript
import { Space, Piece as BasePiece, Player } from 'boardsmith';
import type { MyGame } from './game.js';

export class Board extends Space<MyGame, MyPlayer> {
  boardSize!: number;

  getCell(q: number, r: number): Cell | undefined {
    return this.first(Cell, { q, r });
  }
}

export class Cell extends Space<MyGame, MyPlayer> {
  q!: number;  // Axial column
  r!: number;  // Axial row

  // Algebraic notation (a1, b2, etc.)
  get notation(): string {
    return `${String.fromCharCode(97 + this.q)}${this.r + 1}`;
  }

  isEmpty(): boolean {
    return this.count(Stone) === 0;
  }
}

// Its owner is `stone.player`, which every element already has.
export class Stone extends BasePiece<MyGame, MyPlayer> {}

export class MyPlayer extends Player {
  score: number = 0;
}
```

## Action Pattern (actions.ts)

<!-- typecheck: game src/rules/actions.ts -->
```typescript
import { Action, type ActionDefinition } from 'boardsmith';
import { Cell, Stone } from './elements.js';
import type { MyGame } from './game.js';

export function createPlaceStoneAction(): ActionDefinition {
  return Action.create<MyGame>('placeStone')
    .prompt('Place a stone')
    .chooseElement('cell', {
      prompt: 'Select a cell',
      elementClass: Cell,
      from: (ctx) => ctx.game.board,
      filter: (cell) => cell.isEmpty(),
      boardRef: (cell) => ({
        id: cell.id,
        notation: cell.notation,
      }),
    })
    .execute(({ cell }, ctx) => {
      cell.create(Stone, 'stone', { player: ctx.player });
      ctx.game.message(`${ctx.player.name} placed at ${cell.notation}`);
      return { success: true };
    });
}
```

## Custom UI Component (GameTable.vue)

```vue
<script setup lang="ts">
import { computed } from 'vue';
import { findElements, hexToPixel, getHexPolygonPoints, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();

const HEX_SIZE = 30;
const BOARD_SIZE = 7;

// Find all cells
const cells = computed(() => {
  if (!props.gameView) return [];
  return findElements(props.gameView, { className: 'Cell' });
});

// Calculate SVG viewBox based on board size
const viewBox = computed(() => {
  const padding = HEX_SIZE * 2;
  const width = HEX_SIZE * 2 * BOARD_SIZE + padding * 2;
  const height = HEX_SIZE * Math.sqrt(3) * BOARD_SIZE + padding * 2;
  return `-${padding} -${padding} ${width} ${height}`;
});

// One hex outline, centred on the origin; each cell's <g> moves it into place
const HEX_POINTS = getHexPolygonPoints(HEX_SIZE, 'flat');

// SVG transform that centres a cell's shapes on its pixel position
function cellTransform(q: number, r: number) {
  const { x, y } = hexToPixel(q, r, HEX_SIZE, 'flat');
  return `translate(${x} ${y})`;
}

// Get stone in a cell (if any)
function getCellStone(cell: any) {
  return cell.children?.find((c: any) => c.className === 'Stone');
}

// Each seat's color is a theme token
function getPlayerColor(playerSeat: number) {
  return `var(--bsg-seat-${playerSeat})`;
}

// Check if cell is playable
const canPlace = computed(() => props.availableActions.includes('placeStone'));

function handleCellClick(cell: any) {
  if (!props.isMyTurn || !canPlace.value) return;
  if (getCellStone(cell)) return;  // Cell occupied

  props.actionController.start('placeStone');
  props.actionController.fill('cell', cell.id);
}

// The game is over when the flow completes. GameShell then draws its game-over
// card, with the winners, over this board; to draw your own ending instead, see
// "The End of the Game" in node_modules/boardsmith/docs/custom-ui-guide.md. During time travel
// flowState is null, so this is false.
const isGameOver = computed(() => props.state?.flowState?.complete === true);
</script>

<template>
  <div class="game-board">
    <svg :viewBox="viewBox" class="hex-board">
      <!-- Cells -->
      <g
        v-for="cell in cells"
        :key="cell.id"
        :transform="cellTransform(cell.attributes?.q ?? 0, cell.attributes?.r ?? 0)"
      >
        <polygon
          :points="HEX_POINTS"
          class="hex-cell"
          :class="{
            clickable: canPlace && isMyTurn && !getCellStone(cell),
            occupied: !!getCellStone(cell),
          }"
          @click="handleCellClick(cell)"
        />

        <!-- Stone if present -->
        <circle
          v-if="getCellStone(cell)"
          cx="0"
          cy="0"
          :r="HEX_SIZE * 0.6"
          :style="{ fill: getPlayerColor(getCellStone(cell).attributes?.player?.seat) }"
          class="stone"
        />
      </g>
    </svg>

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

.hex-board {
  width: 100%;
  max-width: 500px;
  height: auto;
}

.hex-cell {
  fill: var(--bsg-surface-2);
  stroke: var(--bsg-line-2);
  stroke-width: 2;
  transition: fill 0.2s;
}

.hex-cell.clickable {
  cursor: pointer;
}

.hex-cell.clickable:hover {
  fill: var(--bsg-surface-3);
}

.hex-cell.occupied {
  cursor: default;
}

.stone {
  stroke: var(--bsg-line-2);
  stroke-width: 2;
  filter: drop-shadow(var(--bsg-shadow-sm));
}

.waiting {
  color: var(--bsg-ink-2);
}
</style>
```

## Key Rules

1. **Axial coordinates** - Use `q` (column) and `r` (row) for hex positions.
2. **Use `hexToPixel()`** - Converts axial coords to pixel positions for SVG.
3. **Use `getHexPolygonPoints()`** - Generates SVG polygon points for hex shapes.
4. **Orientation** - Use `'flat'` (flat-top) or `'pointy'` (pointy-top) consistently.
5. **Board visibility** - Use `contentsVisible()` for the board.
