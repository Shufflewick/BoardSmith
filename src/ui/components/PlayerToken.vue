<script setup lang="ts">
// Shape comes from the seat, never a render index: lists order players differently, and an index gave one player two shapes.
import { computed, ref } from 'vue';
import { seatInk } from '../utils/color-contrast';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';

syncReducedMotionClass();

interface Shape {
  name: string;
  d: string;
  glyphY?: number;
}

const SHAPES_BY_SEAT: readonly Shape[] = [
  { name: 'circle', d: 'M50 0A50 50 0 0 1 50 100A50 50 0 0 1 50 0Z' },
  { name: 'heart', d: 'M50 27.3 50 26.9 50.3 25.5 50.8 23.4 51.9 20.7 53.6 17.7 56 14.6 59.1 11.7 62.7 9.3 67 7.5 71.6 6.7 76.4 6.8 81.2 7.8 85.7 9.9 89.8 12.8 93.3 16.5 95.8 20.8 97.5 25.4 98 30.3 97.5 35.3 95.8 40.3 93.3 45.2 89.8 49.9 85.7 54.5 81.2 58.8 76.4 63.1 71.6 67.2 67 71.2 62.7 75 59.1 78.7 56 82.1 53.6 85.3 51.9 88 50.8 90.3 50.3 91.9 50 93 50 93.3 50 93 49.7 91.9 49.2 90.3 48.1 88 46.4 85.3 44 82.1 40.9 78.7 37.3 75 33 71.2 28.4 67.2 23.6 63.1 18.8 58.8 14.3 54.5 10.2 49.9 6.7 45.2 4.2 40.3 2.5 35.3 2 30.3 2.5 25.4 4.2 20.8 6.7 16.5 10.2 12.8 14.3 9.9 18.8 7.8 23.6 6.8 28.4 6.7 33 7.5 37.3 9.3 40.9 11.7 44 14.6 46.4 17.7 48.1 20.7 49.2 23.4 49.7 25.5 50 26.9Z' },
  { name: 'triangle', d: 'M50 8.4 98 91.6 2 91.6Z', glyphY: 64 },
  { name: 'diamond', d: 'M50 1 99 50 50 99 1 50Z' },
  { name: 'pentagon', d: 'M50 2 98 39 80 98 20 98 2 39Z', glyphY: 54.5 },
  { name: 'hexagon', d: 'M25 5 75 5 100 50 75 95 25 95 0 50Z' },
  { name: 'shield', d: 'M32 3 68 3 95 14 90 63 50 99 10 63 5 14Z', glyphY: 44 },
  { name: 'octagon', d: 'M31 3 69 3 97 31 97 69 69 97 31 97 3 69 3 31Z' },
  { name: 'triarm', d: 'M65.3 98 34.7 98 23.5 59.1 3.9 23.6 25.5 2 50 19.4 74.5 2 96.1 23.6 76.5 59.1Z', glyphY: 50.5 },
  { name: 'star', d: 'M50 4.3 66.3 32.4 98 39.2 76.4 63.4 79.7 95.7 50 82.6 20.3 95.7 23.6 63.4 2 39.2 33.7 32.4Z', glyphY: 55 },
  { name: 'hendecagon', d: 'M50 2.5 76.2 10.2 94.1 30.8 98 57.9 86.6 82.7 63.7 97.5 36.3 97.5 13.4 82.7 2 57.9 5.9 30.8 23.8 10.2Z', glyphY: 51 },
  { name: 'plus', d: 'M26 2 74 2 74 26 98 26 98 74 74 74 74 98 26 98 26 74 2 74 2 26 26 26Z' },
];
const ROUNDED_SQUARE: Shape = { name: 'square', d: 'M29 3H71A26 26 0 0 1 97 29V71A26 26 0 0 1 71 97H29A26 26 0 0 1 3 71V29A26 26 0 0 1 29 3Z' };

const props = withDefaults(
  defineProps<{
    /** Player display name — drives the centered letter unless `glyph` is given. */
    name: string;
    /** Text drawn in place of the name's letter, such as a seat number on a game's own board. */
    glyph?: string;
    /**
     * The player's SEAT — drives the shape. Must be a stable per-player
     * identity, never a position in whichever array is being rendered: a seat's
     * shape has to be invariant under reordering (see the component docstring).
     */
    seat: number;
    /** Player color (CSS color). Falls back to the accent token. */
    color?: string;
    /** Token size in px (square). Letter scales from this unless `--tok-glyph-size` is set. */
    size?: number;
    /** Draws a throbbing outline in the token's own shape, so a glance finds whose turn it is. Every acting token on the page throbs in step. */
    acting?: boolean;
    /** Draws a cross over the token, for a seat the game has put out. */
    out?: boolean;
  }>(),
  { size: 38, acting: false, out: false },
);

const THROB_MS = 1600;
// Set each time the throb starts, as it does again when a hidden list shows, so every ring on the page is at the same point of its throb.
const throbDelay = ref(0);
const alignThrob = () => {
  throbDelay.value = -(performance.now() % THROB_MS);
};

const shape = computed(() => SHAPES_BY_SEAT[props.seat - 1] ?? ROUNDED_SQUARE);

function initial(): string {
  if (props.glyph !== undefined) return props.glyph;
  const trimmed = props.name.trim();
  const generic = trimmed.match(/^(?:player|seat)\s*(\d+)(?:\s*\([^)]*\))?$/i);
  if (generic) return generic[1];
  return (trimmed[0] ?? '?').toUpperCase();
}

const ink = computed<{ ink: string; textShadow?: string; halo: string }>(() => {
  // With no colour the fill is the theme accent, so the glyph takes the accent's own ink.
  if (!props.color) return { ink: 'var(--bsg-accent-ink)', halo: 'var(--bsg-accent)' };
  const seat = seatInk(props.color, 'PlayerToken');
  return { ...seat, halo: seat.ink === '#ffffff' ? '#000000' : '#ffffff' };
});
const CROSS = 'M20 20 80 80M80 20 20 80';
</script>

<template>
  <span
    class="tok"
    :class="`sh-${shape.name}`"
    :style="{
      width: `${size}px`,
      height: `${size}px`,
      fontSize: `var(--tok-glyph-size, ${Math.round(size * 0.42)}px)`,
      '--tok-edge': ink.ink,
      '--tok-halo': ink.halo,
      ...(color ? { '--tc': color } : {}),
    }"
    aria-hidden="true"
  >
    <svg v-if="acting" class="ring" viewBox="0 0 100 100" :style="{ animationDuration: `${THROB_MS}ms`, animationDelay: `${throbDelay}ms` }" @animationstart="alignThrob"><path :d="shape.d" /></svg>
    <svg class="shape" viewBox="0 0 100 100"><path :d="shape.d" /></svg>
    <span
      class="ini"
      :style="{ color: ink.ink, textShadow: ink.textShadow, top: `${shape.glyphY ?? 50}%` }"
    >{{ initial() }}</span>
    <svg v-if="out" class="out-cross" viewBox="0 0 100 100"><path class="halo" :d="CROSS" /><path :d="CROSS" /></svg>
  </span>
</template>

<style scoped>
.tok {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  isolation: isolate;
}
.tok svg {
  position: absolute;
  inset: 1px;
  overflow: visible;
}
.tok path {
  vector-effect: non-scaling-stroke;
  stroke-linejoin: round;
  paint-order: stroke;
}
.tok .shape path {
  fill: var(--tc, var(--bsg-accent));
  stroke: var(--tok-edge);
  stroke-width: 2px;
}
.tok .ring {
  z-index: -1;
  pointer-events: none;
  animation: tok-throb ease-in-out infinite;
}
.tok .ring path {
  fill: var(--bsg-accent);
  stroke: var(--bsg-accent);
  stroke-width: 10px;
}
.tok .out-cross path {
  fill: none;
  stroke: var(--tok-edge);
  stroke-width: 3px;
  stroke-linecap: round;
}
.tok .out-cross .halo {
  stroke: var(--tok-halo);
  stroke-width: 6px;
}
/* The ring alone says who is waited on, so even at its faintest it keeps 3:1 against the default themes' panels (#2252). */
@keyframes tok-throb {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(0.92); opacity: 0.75; }
}
.bs-reduce-motion .tok .ring {
  animation: none;
}
.tok .ini {
  position: absolute;
  left: 50%;
  transform: translate(-50%, -50%);
  font-size: inherit;
  font-weight: 800;
  line-height: 1;
  font-family: var(--bsg-font);
}
</style>
