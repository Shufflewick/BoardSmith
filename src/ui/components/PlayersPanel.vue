<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import PlayerToken from './PlayerToken.vue';
import { readsOn, seatInk } from '../utils/color-contrast.js';
import { effectiveBackground } from '../utils/effective-background.js';
import { devWarn } from '../../utils/dev.js';
import { YOUR_MOVE, describePlaying } from '../composables/liveRegionAnnouncer.js';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';
import type { SeatIdentity } from '../seat-display.js';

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
  /** Array of players in the game */
  players: Player[];
  /** Current player's seat (the viewer) */
  playerSeat: number;
  /**
   * Every seat that has to act right now, the viewer's own included: the one
   * seat of a turn-based step, or every seat a simultaneous step is still
   * waiting on. Each is drawn as acting, the viewer's card says "Your move" and
   * every other says "{name} is playing". One list for both kinds of step.
   */
  dueSeats?: readonly number[];
  /** Compact one-line seat-strip mode for phones. */
  seatStrip?: boolean;
  /**
   * Render the shell's turn-status sentence ("Your move" / "{name} is playing")
   * on the active seat's card. Default true.
   *
   * Set false when the game's own `#player-stats` content already states turn
   * state for the seat — the sentence is then a second, redundant line on the
   * tallest card in the list, and per-seat vertical cost is the binding
   * constraint in a game with many players.
   */
  showTurnStatus?: boolean;
  /**
   * The seats holding an open connection right now, THREE-VALUED exactly as the
   * world wire is (`worldProtocol.ts` on `world_state.presence`):
   *
   * - an array — the truth; every other seat is away;
   * - `null` — the host has no live claim, so nothing is marked. `null` is not
   *   `[]`: an empty array says nobody is here, and a UI must not say that on a
   *   dead socket;
   * - absent — this backend has no presence at all. A table passes nothing.
   *
   * It is a marking on the seat row, not a second list, and it shares the row's
   * one indicator with `Player.connected`. Where a caller supplies both, the
   * per-player flag wins: it is the more specific claim.
   */
  presentSeats?: readonly number[] | null;
  /** The colour treatments each seat card carries. Default: none. */
  playerColorMarks?: readonly PlayerColorMark[];
}>(), {
  playerColorMarks: () => [],
  // Vue casts an absent Boolean prop to false, so this opt-out flag must state its default or every consumer opts out.
  showTurnStatus: true,
});

const turnTick = ref(0);
watch(
  () => (props.dueSeats ?? []).join(','),
  () => { turnTick.value++; },
);

const dueSet = computed(() => new Set(props.dueSeats ?? []));
const presentSet = computed(() => (Array.isArray(props.presentSeats) ? new Set(props.presentSeats) : null));

function isPlayerActive(seat: number): boolean {
  return dueSet.value.has(seat);
}

function turnStatus(player: Player): string {
  if (!isPlayerActive(player.seat)) return '';
  return player.seat === props.playerSeat ? YOUR_MOVE : describePlaying([player.name]);
}

// The token row reserves the acting size, so the phone's top bar keeps its height when no seat acts (#431).
const STRIP_TOKEN_ACTING = 34;
const STRIP_TOKEN_IDLE = 28;

const stripStatus = computed(() => {
  const acting = props.players.filter(p => isPlayerActive(p.seat));
  const youAct = acting.some(p => p.seat === props.playerSeat);
  const others = describePlaying(acting.filter(p => p.seat !== props.playerSeat).map(p => p.name));
  return [youAct ? YOUR_MOVE : '', others].filter(Boolean).join(' · ');
});

function isSeatPresent(player: Player): boolean | undefined {
  if (player.connected !== undefined) return player.connected;
  return presentSet.value?.has(player.seat);
}

const connClass = (player: Player) => (isSeatPresent(player) ? 'is-online' : 'is-offline');
const connLabel = (player: Player) => `${player.name} ${isSeatPresent(player) ? 'connected' : 'disconnected'}`;

const MAX_ROWS = 12;

const visiblePlayers = computed<Player[]>(() => {
  if (props.players.length <= MAX_ROWS) return [...props.players];

  const index = new Map(props.players.map((p, i) => [p.seat, i]));
  const chosen = new Set<number>();
  const take = (p: Player) => { if (chosen.size < MAX_ROWS) chosen.add(p.seat); };

  for (const p of props.players) if (p.seat === props.playerSeat) take(p);
  for (const p of props.players) if (isPlayerActive(p.seat)) take(p);
  for (const p of props.players) if (isSeatPresent(p) === true) take(p);
  for (const p of props.players) take(p);

  return props.players
    .filter(p => chosen.has(p.seat))
    .sort((a, b) => (index.get(a.seat) ?? 0) - (index.get(b.seat) ?? 0));
});

const stripes = computed(() => props.playerColorMarks.includes('stripe'));
const hasStripe = (player: Player) => stripes.value && !!player.color;
const stripeStyle = (player: Player) =>
  hasStripe(player)
    ? { '--bs-seat-color': player.color, '--bs-seat-edge': seatInk(player.color, 'PlayersPanel').ink }
    : undefined;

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

const nameStyle = (player: Player) => (colorNames.value.has(player.seat) ? { color: player.color } : undefined);

watch([() => props.playerColorMarks, visiblePlayers, dueSet, themeTick, panelEl], judgeNames, { flush: 'post' });

const themeObserver = typeof MutationObserver === 'function'
  ? new MutationObserver(() => { themeTick.value++; })
  : undefined;
const schemeQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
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
  /** Custom stats for each player — rendered at the end of the info column. */
  'player-stats'(props: { player: Player }): any;
  /**
   * Custom content directly BENEATH the identity token, in the card's narrow
   * first column (a character portrait, a rank pip — anything that reads as
   * part of the seat's identity rather than its stats). Keeps per-seat height
   * down: content here sits beside the name row instead of stacking under it.
   */
  'player-token-extra'(props: { player: Player }): any;
  /** Custom content with each seat's token in seat-strip mode (under it in the
   *  collapsed rail, beside it in the phone strip), for the one number a player
   *  needs at a glance. */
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
      :style="{ minHeight: `${STRIP_TOKEN_ACTING}px` }"
      @scroll.passive="measureOverflow"
    >
      <span
        v-for="player in visiblePlayers"
        :key="player.seat"
        class="pt"
        :class="{ 'strip-active': isPlayerActive(player.seat) }"
        :style="$slots['player-strip-extra'] && { gridTemplateRows: `${STRIP_TOKEN_ACTING}px` }"
        :title="stripTitle(player)"
      >
        <PlayerToken
          :name="player.name"
          :seat="player.seat"
          :color="player.color"
          :size="isPlayerActive(player.seat) ? STRIP_TOKEN_ACTING : STRIP_TOKEN_IDLE"
          :acting="isPlayerActive(player.seat)"
          :out="player.out !== undefined"
        />
        <span class="sr-only">{{ stripTitle(player) }}</span>
        <slot name="player-strip-extra" :player="player"></slot>
      </span>
    </div>
    <!-- Always mounted, even empty, because a live region inserted together with its text is not read. -->
    <span class="strip-status sr-only" role="status">{{ stripStatus }}</span>
    <span v-if="hiddenCount > 0" class="players-overflow">{{ overflowText }}</span>
  </div>

  <div v-else ref="panelEl" class="players-panel" role="list" aria-label="Players">
    <div
      v-for="player in visiblePlayers"
      :key="player.seat"
      class="player-card"
      :class="{ current: isPlayerActive(player.seat), 'color-stripe': hasStripe(player), 'is-out': player.out !== undefined }"
      :style="stripeStyle(player)"
      :data-seat="player.seat"
      role="listitem"
      :aria-current="isPlayerActive(player.seat) ? 'true' : undefined"
    >
      <span
        v-if="isPlayerActive(player.seat)"
        :key="`pulse-${player.seat}-${turnTick}`"
        class="turn-pulse"
        aria-hidden="true"
      ></span>

      <div class="player-token-wrap">
        <PlayerToken :name="player.name" :seat="player.seat" :color="player.color" :size="38" :out="player.out !== undefined" />
        <slot name="player-token-extra" :player="player"></slot>
      </div>

      <div class="player-info">
        <div class="player-name-row">
          <span v-if="isPlayerActive(player.seat)" class="turn-indicator-dot"></span>
          <span class="player-name" :style="nameStyle(player)">{{ player.name }}</span>
          <span v-if="player.out !== undefined" class="out-label">{{ player.out }}</span>
          <span v-if="player.seat === playerSeat" class="you-badge">(You)</span>
          <span
            v-if="isSeatPresent(player) !== undefined"
            class="conn-status"
            :class="connClass(player)"
            role="img"
            :aria-label="connLabel(player)"
          ></span>
        </div>
        <div v-if="showTurnStatus && isPlayerActive(player.seat)" class="turn-status">
          {{ turnStatus(player) }}
        </div>
        <slot name="player-stats" :player="player"></slot>
      </div>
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

.player-card.current {
  background: color-mix(in srgb, var(--bsg-accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--bsg-accent) 35%, transparent);
}

/* After .current, whose background shorthand would clear the hairline. */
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

.turn-status {
  font-size: 12px;
  color: var(--bsg-ink);
  font-weight: 600;
  margin-top: 3px;
}

.turn-indicator-dot {
  position: relative;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--bsg-accent);
  flex-shrink: 0;
}

/* Animate transform and opacity only: animating box-shadow repainted every frame and kept an idle board busy. */
.turn-indicator-dot::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 50%;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--bsg-accent) 22%, transparent);
  animation: breathe 2.1s ease-in-out infinite;
}

@keyframes breathe {
  0%, 100% { transform: scale(0.55); opacity: 0; }
  50% { transform: scale(1); opacity: 1; }
}

.turn-pulse {
  position: absolute;
  inset: -1px;
  border-radius: inherit;
  border: 2px solid var(--bsg-accent);
  pointer-events: none;
  opacity: 0;
  animation: turn-attention 900ms var(--bsg-ease, ease-out) 1 both;
}

@keyframes turn-attention {
  0%   { opacity: 0;    transform: scale(1); }
  18%  { opacity: 0.95; transform: scale(1); }
  100% { opacity: 0;    transform: scale(1.04); }
}

.bs-reduce-motion .turn-indicator-dot::after {
  animation: none;
}
.bs-reduce-motion .player-card.current {
  border: 2px solid var(--bsg-accent);
}
.bs-reduce-motion .turn-pulse {
  display: none;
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

<style scoped src="./sr-only.css"></style>
