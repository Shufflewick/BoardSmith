<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import PlayerToken from './PlayerToken.vue';
import { readsOn, seatInk } from '../utils/color-contrast.js';
import { effectiveBackground } from '../utils/effective-background.js';
import { devWarn } from '../../utils/dev.js';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';
import type { SeatIdentity } from '../seat-display.js';
import './sr-only.css';

syncReducedMotionClass();

export interface Player extends SeatIdentity {
  /**
   * Live WebSocket connection status (humans only). `undefined` means unknown —
   * e.g. bot slots or modes with no lobby — in which case no indicator is shown
   * (presence is never fabricated).
   */
  connected?: boolean;
  /** Set while the game has put this seat out: the label said with its name, such as "Fell". */
  out?: string;
  /** Set while the game waits on this seat: its token is enlarged and ringed, and every seat not waited on is dimmed. */
  waited?: boolean;
}

/**
 * A treatment that marks a seat card with its player's colour, drawn by
 * BoardSmith so every game's panel stays alike:
 *
 * - `'stripe'`: a stripe in the player's colour down the card's edge;
 * - `'name'`: the name in the player's colour, where it reads on the card at
 *   WCAG AA, else in the normal text colour.
 */
export type PlayerColorMark = 'stripe' | 'name';

const props = withDefaults(defineProps<{
  players: Player[];
  playerSeat: number;
  seatStrip?: boolean;
  playerColorMarks?: readonly PlayerColorMark[];
}>(), {
  playerColorMarks: () => [],
});

// The strip reserves one token size, so the phone's top bar keeps its height (#431).
const STRIP_TOKEN = 28;

const connClass = (player: Player) => (player.connected ? 'is-online' : 'is-offline');
const connLabel = (player: Player) => `${player.name} ${player.connected ? 'connected' : 'disconnected'}`;

const MAX_ROWS = 12;

const visiblePlayers = computed<Player[]>(() => {
  if (props.players.length <= MAX_ROWS) return [...props.players];

  const chosen = new Set<number>();
  const take = (p: Player) => { if (chosen.size < MAX_ROWS) chosen.add(p.seat); };

  for (const p of props.players) if (p.seat === props.playerSeat) take(p);
  for (const p of props.players) if (p.waited === true) take(p);
  for (const p of props.players) if (p.connected === true) take(p);
  for (const p of props.players) take(p);

  return props.players.filter(p => chosen.has(p.seat));
});

const stripes = computed(() => props.playerColorMarks.includes('stripe'));
const hasStripe = (player: Player) => stripes.value && !!player.color;
const stripeStyle = ({ color }: Player) =>
  stripes.value && color ? { '--bs-seat-color': color, '--bs-seat-edge': seatInk(color, 'PlayersPanel').ink } : undefined;

const panelEl = ref<HTMLElement>();
const colorNames = ref<ReadonlySet<number>>(new Set());
const themeTick = ref(0);

function nameReads(player: Player, name: Element): boolean {
  try {
    return readsOn(player.color!, effectiveBackground(name));
  } catch (err) {
    devWarn(
      `PlayersPanel-name-color:${player.color}`,
      `PlayersPanel writes ${player.name}'s name in the normal text colour, because it cannot judge whether ` +
        `"${player.color}" reads on the card. ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

function judgeNames(): void {
  const seats = new Set<number>();
  if (props.playerColorMarks.includes('name') && panelEl.value) {
    for (const player of visiblePlayers.value) {
      const name = panelEl.value.querySelector(`.player-card[data-seat="${player.seat}"] .player-name`);
      if (player.color && name && nameReads(player, name)) seats.add(player.seat);
    }
  }
  const same = seats.size === colorNames.value.size && [...seats].every((seat) => colorNames.value.has(seat));
  if (!same) colorNames.value = seats;
}

const stripTitle = (player: Player) => (player.out === undefined ? player.name : `${player.name}: ${player.out}`);
const stripSaid = (player: Player) => (player.waited === true ? `${stripTitle(player)}, to move` : stripTitle(player));

// Dimming only says something while some seat is waited on.
const anyWaited = computed(() => props.players.some((player) => player.waited === true));
const waitClass = (player: Player) => ({ 'is-waited': player.waited === true, 'is-idle': anyWaited.value && player.waited !== true });

const nameStyle = (player: Player) => (colorNames.value.has(player.seat) ? { color: player.color } : undefined);

watch([() => props.playerColorMarks, visiblePlayers, themeTick, panelEl], judgeNames, { flush: 'post' });

const themeObserver = typeof MutationObserver === 'function'
  ? new MutationObserver(() => { themeTick.value++; })
  : undefined;
const schemeQuery = typeof window !== 'undefined'
  ? window.matchMedia('(prefers-color-scheme: light)')
  : undefined;
const bumpTheme = () => { themeTick.value++; };
onMounted(() => {
  themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
  schemeQuery?.addEventListener('change', bumpTheme);
  judgeNames();
});
onUnmounted(() => {
  themeObserver?.disconnect();
  schemeQuery?.removeEventListener('change', bumpTheme);
});

const tokensEl = ref<HTMLElement>();
const overflow = ref({ start: false, end: false });

function measureOverflow(): void {
  const row = tokensEl.value;
  if (!row) return;
  // A pixel of slack, since a fractional scroll position never lands exactly on the end.
  const start = row.scrollLeft > 1;
  const end = row.scrollLeft < row.scrollWidth - row.clientWidth - 1;
  if (start !== overflow.value.start || end !== overflow.value.end) overflow.value = { start, end };
}

const seatResizes = typeof ResizeObserver === 'function' ? new ResizeObserver(measureOverflow) : undefined;
watch([tokensEl, visiblePlayers], () => {
  seatResizes?.disconnect();
  const row = tokensEl.value;
  if (!row) return;
  for (const seat of [row, ...row.children]) seatResizes?.observe(seat);
  measureOverflow();
}, { flush: 'post' });
onUnmounted(() => seatResizes?.disconnect());

const hiddenCount = computed(() => props.players.length - visiblePlayers.value.length);
const overflowText = computed(() => `and ${hiddenCount.value} ${hiddenCount.value === 1 ? 'other' : 'others'}`);

defineSlots<{
  'player-stats'(props: { player: Player }): any;
  // Across the card, under its token, name and stats.
  'player-details'(props: { player: Player }): any;
  // Beside the name row rather than under it, which keeps each seat short.
  'player-token-extra'(props: { player: Player }): any;
  // Under the token in the collapsed rail, beside it in the phone strip.
  'player-strip-extra'(props: { player: Player }): any;
}>();
</script>

<template>
  <div v-if="seatStrip" class="players-panel seat-strip" role="group" aria-label="Players">
    <div
      ref="tokensEl"
      class="strip-tokens"
      :class="{ 'overflows-start': overflow.start, 'overflows-end': overflow.end }"
      data-bs-scrolls="x"
      :style="{ minHeight: `${STRIP_TOKEN}px` }"
      @scroll.passive="measureOverflow"
    >
      <span
        v-for="player in visiblePlayers"
        :key="player.seat"
        class="pt"
        :class="waitClass(player)"
        :style="$slots['player-strip-extra'] && { gridTemplateRows: `${STRIP_TOKEN}px` }"
        :title="stripTitle(player)"
      >
        <PlayerToken
          class="seat-token"
          :name="player.name"
          :seat="player.seat"
          :color="player.color"
          :size="STRIP_TOKEN"
          :out="player.out !== undefined"
          :acting="player.waited === true"
        />
        <span class="bs-sr-only">{{ stripSaid(player) }}</span>
        <slot name="player-strip-extra" :player="player"></slot>
      </span>
    </div>
    <span v-if="hiddenCount > 0" class="players-overflow">{{ overflowText }}</span>
  </div>

  <div v-else ref="panelEl" class="players-panel" role="list" aria-label="Players">
    <div
      v-for="player in visiblePlayers"
      :key="player.seat"
      class="player-card"
      :class="{ 'color-stripe': hasStripe(player), 'is-out': player.out !== undefined, ...waitClass(player) }"
      :style="stripeStyle(player)"
      :data-seat="player.seat"
      role="listitem"
    >
      <div class="player-token-wrap">
        <PlayerToken class="seat-token" :name="player.name" :seat="player.seat" :color="player.color" :size="38" :out="player.out !== undefined" :acting="player.waited === true" />
        <slot name="player-token-extra" :player="player"></slot>
      </div>

      <div class="player-info">
        <div class="player-name-row">
          <span class="player-name" :style="nameStyle(player)">{{ player.name }}</span>
          <span v-if="player.out !== undefined" class="out-label">{{ player.out }}</span>
          <span v-if="player.seat === playerSeat" class="you-badge">(You)</span>
          <span v-if="player.waited === true" class="bs-sr-only">, to move</span>
          <span
            v-if="player.connected !== undefined"
            class="conn-status"
            :class="connClass(player)"
            role="img"
            :aria-label="connLabel(player)"
          ></span>
        </div>
        <slot name="player-stats" :player="player"></slot>
      </div>

      <div class="player-details"><slot name="player-details" :player="player"></slot></div>
    </div>

    <p v-if="hiddenCount > 0" class="players-overflow">{{ overflowText }}</p>
  </div>
</template>

<style scoped>

.players-panel {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.player-card {
  position: relative;
  display: grid;
  grid-template-columns: 38px 1fr;
  gap: 11px;
  align-items: start;
  padding: 9px;
  border-radius: var(--bsg-r-md);
  border: 1px solid transparent;
  background: var(--bsg-field);
}

.player-card.color-stripe {
  box-shadow: inset 4px 0 0 var(--bs-seat-color);
  background-image: linear-gradient(to right, transparent 4px, var(--bs-seat-edge) 4px 5px, transparent 5px);
  background-repeat: no-repeat;
}

.player-card.is-out {
  outline: 2px dashed var(--bsg-ink-3);
  outline-offset: -2px;
}

.player-card.is-out .player-name {
  text-decoration: line-through;
}

.out-label {
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--bsg-ink-2);
}

.player-token-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  width: 38px;
  flex: none;
}

.player-info {
  min-width: 0;
}

/* Scaled, not resized, so the phone's bar keeps its height; the margin keeps its ring off a neighbour beside it. */
.is-waited .seat-token {
  transform: scale(1.15);
}
.strip-tokens .is-waited .seat-token {
  margin-inline: 4px;
}

.is-idle .seat-token {
  opacity: 0.45;
}

.player-details {
  grid-column: 1 / -1;
  min-width: 0;
}

/* Gone from the grid, so a card with no details keeps no gap for them. */
.player-details:empty {
  display: none;
}

.player-name-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.player-name {
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.you-badge {
  color: var(--bsg-ink);
  font-size: 0.8rem;
  margin-left: 4px;
}

.conn-status {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  margin-left: auto;
}
.conn-status.is-online {
  background: var(--bsg-ok);
}
.conn-status.is-offline {
  background: transparent;
  border: 1.5px solid var(--bsg-away);
}

.seat-strip {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--bsg-s2);
}

.strip-tokens {
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
  align-items: center;
  justify-content: center;
}

/* Fades the edge that seats are hidden past, so a scrolling strip shows there is more of it. */
.strip-tokens.overflows-start {
  --strip-start: transparent;
}
.strip-tokens.overflows-end {
  --strip-end: transparent;
}
.strip-tokens:is(.overflows-start, .overflows-end) {
  mask-image: linear-gradient(to right, var(--strip-start, black), black 24px, black calc(100% - 24px), var(--strip-end, black));
}

.strip-tokens .pt {
  display: grid;
  place-items: center;
  gap: 4px;
}

.players-overflow {
  margin: 2px 0 0;
  padding: 0 9px;
  font-size: 12px;
  color: var(--bsg-ink-3);
}
</style>
