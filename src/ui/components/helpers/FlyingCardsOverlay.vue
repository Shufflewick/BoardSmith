<script setup lang="ts">
import type { FlyingCard } from '../../composables/useFlyingElements.js';
import { inject, type CSSProperties } from 'vue';
import { DEFAULT_COLOR_PALETTE } from '../../../engine/element/seat-defaults.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';
import { seatDisplay } from '../../seat-display.js';
import { isUrlImage, isSpriteImage, getImageSrc, getSpriteStyle } from '../../utils/image.js';
import { getSuitSymbol, getSuitColor } from '../../composables/useCardDisplay.js';
import { syncReducedMotionClass } from '../../composables/reducedMotion.js';

syncReducedMotionClass();

defineProps<{
  /** Array of flying cards from useFlyingElements composable */
  flyingCards: readonly FlyingCard[];
}>();

const players = inject(GAME_CONTEXT_KEYS.players, undefined);

function getRenderMode(cardData: Record<string, unknown>): 'image' | 'card' | 'piece' | 'default' {
  if (cardData.faceImage || cardData.backImage) return 'image';
  if (cardData.rank || cardData.suit) return 'card';
  if (typeof cardData.playerSeat === 'number') return 'piece';
  return 'default';
}

function getPlayerColor(playerSeat: number): string {
  return seatDisplay(players?.value ?? [], playerSeat).color
    ?? DEFAULT_COLOR_PALETTE[(playerSeat - 1) % DEFAULT_COLOR_PALETTE.length];
}

function getPieceStyle(cardData: Record<string, unknown>): CSSProperties {
  const playerSeat = cardData.playerSeat as number;
  return {
    backgroundColor: getPlayerColor(playerSeat),
  };
}
</script>

<template>
  <Teleport to="body">
    <div class="flying-cards-overlay">
      <div
        v-for="card in flyingCards"
        :key="card.id"
        class="flying-card"
        :class="{ flipping: card.isFlipped }"
        :style="card.style"
      >
        <slot name="card" :card="card">
          <div
            v-if="getRenderMode(card.cardData) === 'piece'"
            class="piece-inner"
            :style="getPieceStyle(card.cardData)"
          ></div>

          <div v-else class="card-inner" :class="{ flipped: card.isFlipped }">
            <div
              class="card-face card-front"
              :class="{ 'has-image': card.cardData.faceImage }"
              :style="{ color: getSuitColor(card.cardData.suit || '') }"
            >
              <img
                v-if="isUrlImage(card.cardData.faceImage)"
                :src="getImageSrc(card.cardData.faceImage)"
                class="card-image"
                :alt="`${card.cardData.rank}${card.cardData.suit}`"
              />
              <div
                v-else-if="isSpriteImage(card.cardData.faceImage)"
                class="card-image card-sprite"
                :style="getSpriteStyle(card.cardData.faceImage)"
              ></div>
              <template v-else>
                <span class="rank">{{ card.cardData.rank }}</span>
                <span class="suit">{{ getSuitSymbol(card.cardData.suit || '') }}</span>
              </template>
            </div>
            <div
              class="card-face card-back"
              :class="{ 'has-image': card.cardData.backImage, 'has-color': card.cardData.backColor }"
              :style="card.cardData.backColor ? { background: card.cardData.backColor } : undefined"
            >
              <img
                v-if="isUrlImage(card.cardData.backImage)"
                :src="getImageSrc(card.cardData.backImage)"
                class="card-image"
                alt="Card back"
              />
              <div
                v-else-if="isSpriteImage(card.cardData.backImage)"
                class="card-image card-sprite"
                :style="getSpriteStyle(card.cardData.backImage)"
              ></div>
            </div>
          </div>
        </slot>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.flying-cards-overlay {
  font-family: var(--bsg-font);
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 9999;
  perspective: 1000px;
}

.flying-card {
  transform-style: preserve-3d;
}

.piece-inner {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  box-shadow:
    0 4px 8px rgba(0, 0, 0, 0.3),
    inset 0 2px 4px rgba(255, 255, 255, 0.3),
    inset 0 -2px 4px rgba(0, 0, 0, 0.2);
  border: 2px solid rgba(0, 0, 0, 0.3);
}

.card-inner {
  width: 100%;
  height: 100%;
  position: relative;
  transform-style: preserve-3d;
}

.card-inner.flipped {
  transform: rotateY(180deg);
}

.card-face {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  font-weight: bold;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
}

.card-front {
  background: var(--bsg-surface);
}

.card-front .rank {
  font-size: 1.3rem;
}

.card-front .suit {
  font-size: 1.5rem;
}

.card-back {
  background: var(--bsg-card-back);
  transform: rotateY(180deg);
}

.card-back.has-color {
}

.card-back:not(.has-image):not(.has-color)::before {
  content: '';
  width: 60%;
  height: 70%;
  background: repeating-linear-gradient(
    45deg,
    var(--bsg-line),
    var(--bsg-line) 2px,
    transparent 2px,
    transparent 8px
  );
  border-radius: 4px;
}

.card-face.has-image {
  background: transparent;
  padding: 0;
  display: block;
}

.card-back.has-image {
  background: transparent;
  display: block;
}

.card-image {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  border-radius: 8px;
  object-fit: contain;
}

.card-sprite {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  border-radius: 8px;
  background-repeat: no-repeat;
}

.bs-reduce-motion .card-inner {
  transition: none;
}

.bs-reduce-motion .flying-card {
  transition: none !important;
}
</style>
