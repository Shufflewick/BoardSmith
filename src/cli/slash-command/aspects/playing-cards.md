# Playing Cards Aspect

**Documentation:** Read `node_modules/boardsmith/docs/core-concepts.md` (Deck, Hand, Card sections) and `node_modules/boardsmith/docs/ui-components.md` (Card display helpers) before using this template.

## Element Setup (game.ts)

<!-- typecheck: game src/rules/game.ts -->
```typescript
import { Game, type GameOptions } from 'boardsmith';
import { Card, Hand, DrawPile, MyPlayer } from './elements.js';

export class MyGame extends Game<MyGame, MyPlayer> {
  // Tells the engine to construct each player as a MyPlayer
  static PlayerClass = MyPlayer;

  deck!: DrawPile;

  constructor(options: GameOptions) {
    super(options);

    this.registerElements([Card, Hand, DrawPile]);

    // Create deck with standard 52 cards
    this.deck = this.create(DrawPile, 'deck');
    this.deck.contentsHidden();

    const suits = ['H', 'D', 'C', 'S'] as const;
    const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

    for (const suit of suits) {
      for (const rank of ranks) {
        this.deck.create(Card, `${rank}${suit}`, { suit, rank });
      }
    }

    this.deck.shuffle();

    // Create player hands and deal
    for (const player of this.players) {
      player.hand = this.create(Hand, `hand-${player.seat}`);
      player.hand.player = player;
      player.hand.contentsVisibleToOwner();
    }

    // Deal 5 cards to each player
    for (let i = 0; i < 5; i++) {
      for (const player of this.players) {
        const card = this.deck.first(Card);
        if (card) card.putInto(player.hand);
      }
    }
  }
}
```

## Elements (elements.ts)

<!-- typecheck: game src/rules/elements.ts -->
```typescript
import { Card as BaseCard, Hand as BaseHand, Deck, Player } from 'boardsmith';
import type { MyGame } from './game.js';

export class Card extends BaseCard<MyGame, MyPlayer> {
  suit!: 'H' | 'D' | 'C' | 'S';
  rank!: string;

  get value(): number {
    const values: Record<string, number> = { 'A': 1, 'J': 11, 'Q': 12, 'K': 13 };
    return values[this.rank] ?? parseInt(this.rank);
  }
}

export class Hand extends BaseHand<MyGame, MyPlayer> {}

export class DrawPile extends Deck<MyGame, MyPlayer> {}

export class MyPlayer extends Player {
  hand!: Hand;
  score: number = 0;
}
```

## Action Patterns (actions.ts)

<!-- typecheck: game src/rules/actions.ts -->
```typescript
import { Action, type ActionDefinition } from 'boardsmith';
import { Card } from './elements.js';
import type { MyGame } from './game.js';

// Draw a card
export function createDrawAction(): ActionDefinition {
  return Action.create<MyGame>('draw')
    .prompt('Draw a card')
    .execute((args, ctx) => {
      const card = ctx.game.deck.first(Card);
      if (!card) {
        return { success: false, error: 'The deck is empty.' };
      }
      card.putInto(ctx.player.hand);
      ctx.game.message(`${ctx.player.name} drew a card`);
      return { success: true };
    });
}

// Play a card from hand
export function createPlayAction(): ActionDefinition {
  return Action.create<MyGame>('play')
    .prompt('Play a card')
    .chooseElement('card', {
      prompt: 'Select a card to play',
      elementClass: Card,
      from: (ctx) => ctx.player.hand,
    })
    .execute(({ card }, ctx) => {
      card.remove();
      ctx.game.message(`${ctx.player.name} played ${card.rank}${card.suit}`);
      return { success: true };
    });
}
```

## Custom UI Component (GameTable.vue)

```vue
<script setup lang="ts">
import { computed } from 'vue';
import { findElements, getSuitSymbol, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();

// Find my hand - search for Hand element owned by this player
const myHand = computed(() => {
  if (!props.gameView) return [];
  const hands = findElements(props.gameView, { className: 'Hand' });
  const myHandElement = hands.find(h => h.attributes?.player?.seat === props.playerSeat);
  return myHandElement?.children ?? [];
});

// Find deck for card count display
const deck = computed(() => {
  if (!props.gameView) return null;
  const decks = findElements(props.gameView, { className: 'DrawPile' });
  return decks[0] ?? null;
});

const deckCount = computed(() => deck.value?.children?.length ?? 0);

// The game is over when the flow completes. GameShell then draws its game-over
// card, with the winners, over this board; to draw your own ending instead, see
// "The End of the Game" in node_modules/boardsmith/docs/custom-ui-guide.md. During time travel
// flowState is null, so this is false.
const isGameOver = computed(() => props.state?.flowState?.complete === true);

// Action availability
const canDraw = computed(() => props.availableActions.includes('draw'));
const canPlay = computed(() => props.availableActions.includes('play'));

function suitClass(suit: string) {
  return suit === 'H' || suit === 'D' ? 'red-suit' : 'black-suit';
}

function handleDraw() {
  props.actionController.start('draw');
}

function handlePlayCard(cardId: number) {
  // Use start() then fill() for chooseElement actions
  props.actionController.start('play');
  props.actionController.fill('card', cardId);
}
</script>

<template>
  <div class="game-board">
    <!-- Deck area -->
    <div class="deck-area">
      <div class="deck-pile" @click="canDraw && isMyTurn && handleDraw()">
        <div class="card-back">
          <span class="deck-count">{{ deckCount }}</span>
        </div>
      </div>
      <button
        v-if="canDraw && isMyTurn"
        @click="handleDraw"
        class="action-button"
      >
        Draw Card
      </button>
    </div>

    <!-- My hand -->
    <div class="hand-area">
      <h3>Your Hand</h3>
      <div class="hand">
        <div
          v-for="card in myHand"
          :key="card.id"
          class="card"
          :class="{ playable: canPlay && isMyTurn }"
          @click="canPlay && isMyTurn && handlePlayCard(card.id)"
        >
          <!-- A card whose face this player may not see arrives without its suit -->
          <template v-if="card.attributes?.suit">
            <span class="rank" :class="suitClass(card.attributes.suit)">{{ card.attributes.rank }}</span>
            <span class="suit" :class="suitClass(card.attributes.suit)">{{ getSuitSymbol(card.attributes.suit) }}</span>
          </template>
          <div v-else class="card-back" />
        </div>
      </div>
    </div>

    <p v-if="!isMyTurn && !isGameOver" class="waiting">Waiting for other player...</p>
  </div>
</template>

<style scoped>
.game-board {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px;
  gap: 24px;
}

.deck-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.deck-pile {
  cursor: pointer;
}

.card-back {
  width: 60px;
  height: 84px;
  background: var(--bsg-surface-3);
  border: 2px solid var(--bsg-line-2);
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.deck-count {
  background: var(--bsg-surface);
  padding: 4px 8px;
  border-radius: 4px;
  color: var(--bsg-ink);
  font-weight: bold;
}

.hand-area {
  width: 100%;
  max-width: 600px;
}

.hand-area h3 {
  margin-bottom: 12px;
  color: var(--bsg-ink-2);
}

.hand {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}

.card {
  width: 60px;
  height: 84px;
  background: var(--bsg-surface);
  border: 2px solid var(--bsg-line-2);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  font-weight: bold;
  transition: transform 0.2s, box-shadow 0.2s;
}

.card.playable {
  cursor: pointer;
  border-color: var(--bsg-accent);
}

.card.playable:hover {
  transform: translateY(-12px);
  box-shadow: 0 8px 16px color-mix(in srgb, var(--bsg-accent) 30%, transparent);
}

.rank {
  font-size: 1.4rem;
}

.suit {
  font-size: 1.2rem;
}

.red-suit {
  color: var(--bsg-danger);
}

.black-suit {
  color: var(--bsg-ink);
}

.action-button {
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  border: none;
  padding: 10px 20px;
  border-radius: 8px;
  font-weight: bold;
  cursor: pointer;
}

.waiting {
  color: var(--bsg-ink-2);
}
</style>
```

## Key Rules

1. **Use `findElements()`** - Searches entire tree recursively to find nested elements.
2. **Use `getSuitSymbol()`** - From `boardsmith/ui` for card display; colour suits with theme tokens, so they read in both themes.
3. **Visibility** - Use `contentsHidden()` for deck, `contentsVisibleToOwner()` for hands.
4. **Card movement** - Use `card.putInto(destination)` to move cards.
5. **chooseElement actions** - Use `start()` then `fill()` for user selections.
