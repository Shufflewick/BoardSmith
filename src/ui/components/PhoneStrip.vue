<script setup lang="ts">
// The phone's top strip: the seats and one menu button, which opens the menu bar in the strip's place (#2084).
import { computed, ref } from 'vue';
import PlayersPanel, { type Player } from './PlayersPanel.vue';
import PhoneMenuBar from './PhoneMenuBar.vue';
import type { HostChrome } from '../hostChrome.js';
import { unreadFor, type ActionsState, type HostBarItem } from './shellBar.js';

const props = defineProps<{
  players: Player[];
  playerSeat: number;
  dueSeats?: readonly number[];
  presentSeats?: readonly number[] | null;
  /** Put `#player-strip-extra` beside each token rather than below it. */
  extraBeside: boolean;
  /** What the drawer under the strip holds, such as "Players and log". */
  drawerName: string;
  unreadLogCount: number;
  /** The adapter's connection, drawn as a dot on the menu button. */
  connection: { readonly tone: string } | null;
  hostChrome: HostChrome | null;
  hasControls: boolean;
  actions: ActionsState;
}>();

const expanded = defineModel<boolean>('expanded', { required: true });

const emit = defineEmits<{
  choose: [item: HostBarItem];
  'toggle-actions': [];
}>();

defineSlots<{
  'player-strip-extra'?(props: { player: Player }): unknown;
  controls?(): unknown;
}>();

const unread = computed(() => props.unreadLogCount + unreadFor('chat', props.hostChrome) + unreadFor('messages', props.hostChrome));
const badge = computed(() => (expanded.value || unread.value === 0 ? null : String(Math.min(unread.value, 99)) + (unread.value > 99 ? '+' : '')));
const label = computed(() => {
  if (expanded.value) return 'Close menu';
  const parts = [`Open menu, ${props.drawerName.toLowerCase()}`];
  if (unread.value > 0) parts.push(`${unread.value} new`);
  if (props.actions.attention) parts.push('your move');
  return parts.join(', ');
});

const toggleEl = ref<HTMLElement | null>(null);
defineExpose({ focusToggle: () => toggleEl.value?.focus() });
</script>

<template>
  <div class="mobile-strip" :class="{ 'mobile-strip--extra-beside': extraBeside, 'mobile-strip--open': expanded }" :style="expanded ? hostChrome?.theme : undefined">
    <PhoneMenuBar v-if="expanded" :chrome="hostChrome" :has-controls="hasControls" :actions="actions" @choose="emit('choose', $event)" @toggle-actions="emit('toggle-actions')">
      <template #controls><slot name="controls"></slot></template>
    </PhoneMenuBar>
    <PlayersPanel v-else class="mobile-strip__players" :players="players" :player-seat="playerSeat" :due-seats="dueSeats" :present-seats="presentSeats" seat-strip>
      <template v-if="$slots['player-strip-extra']" #player-strip-extra="{ player }">
        <slot name="player-strip-extra" :player="player"></slot>
      </template>
    </PlayersPanel>
    <button
      ref="toggleEl"
      class="mobile-strip__toggle"
      type="button"
      :aria-expanded="expanded"
      :aria-label="label"
      data-testid="bs-menu-toggle"
      @click="expanded = !expanded"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span v-if="badge" class="mobile-strip__unread" data-bs-unread aria-hidden="true">{{ badge }}</span>
      <span v-else-if="!expanded && actions.attention" class="mobile-strip__attention" aria-hidden="true"></span>
      <span v-if="connection" class="mobile-strip__conn" :class="connection.tone" aria-hidden="true"></span>
    </button>
  </div>
</template>

<style scoped>
.mobile-strip {
  display: none;
}
.mobile-strip__conn.connected { background: var(--bsg-ok); }
.mobile-strip__conn.stale     { background: var(--bsg-warn); }
.mobile-strip__conn.connecting { background: var(--bsg-away); }

@media (width < 640px) {
  .mobile-strip {
    display: flex;
    align-items: center;
    gap: var(--bsg-s2);
    position: relative;
    z-index: 2;
    box-sizing: border-box;
    min-height: 56px;
    padding: 6px calc(var(--bsg-host-corner-width) + 6px) 6px var(--bsg-s3);
    background: var(--bsg-surface);
    color: var(--bsg-ink);
  }
  .mobile-strip--open {
    gap: 2px;
    padding-left: 6px;
    border-bottom: 1px solid var(--bsg-line);
  }
  .mobile-strip__conn {
    position: absolute;
    bottom: 4px;
    right: 4px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--bsg-away);
    border: 1px solid var(--bsg-surface);
    pointer-events: none;
  }
  .mobile-strip__attention {
    position: absolute;
    top: -2px;
    right: -2px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--bsg-accent);
    border: 1px solid var(--bsg-surface);
    pointer-events: none;
  }
  .mobile-strip__players {
    flex: 1;
    min-width: 0;
  }
  .mobile-strip :deep(.seat-strip) {
    justify-content: flex-start;
  }
  .mobile-strip :deep(.strip-tokens) {
    flex-wrap: nowrap;
    justify-content: flex-start;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 3px;
    margin: -3px;
  }
  .mobile-strip--extra-beside :deep(.strip-tokens .pt) {
    grid-auto-flow: column;
  }
  .mobile-strip__unread {
    position: absolute;
    top: -2px;
    right: -2px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    border-radius: 999px;
    background: var(--bsg-accent);
    color: var(--bsg-bg);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }

  .mobile-strip__toggle {
    flex: none;
    display: grid;
    place-items: center;
    position: relative;
    width: 44px;
    height: 44px;
    border-radius: var(--bsg-r-sm);
    background: var(--bsg-surface-2);
    border: 1px solid var(--bsg-line);
    color: var(--bsg-ink);
    cursor: pointer;
  }
  .mobile-strip__toggle svg {
    width: 16px;
    height: 16px;
    stroke: currentColor;
    fill: none;
    stroke-width: 2;
    transition: transform var(--bsg-dur-fast);
  }
  .mobile-strip--open .mobile-strip__toggle svg {
    transform: rotate(180deg);
  }
}
</style>
