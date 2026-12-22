<script setup lang="ts">
// The stepped engine's adapter onto BoardSmith's one game shell: the board, the moves, the players and the log go where every engine's do.
import { computed, defineComponent, h, onErrorCaptured, ref, shallowRef, watch, type Component } from 'vue';
import PlayShell from '../../ui/components/PlayShell.vue';
import ControlsMenu from '../../ui/components/ControlsMenu.vue';
import type { Player } from '../../ui/components/PlayersPanel.vue';
import { hostConnectionNote } from '../../ui/components/shellBar.js';
import { useLayoutSize } from '../../ui/composables/useLayoutSize.js';
import { useSeatColors } from '../../ui/composables/seatColors.js';
import ActionPanel from './ActionPanel.vue';
import MessageLog from './MessageLog.vue';
import ViewFields from './ViewFields.vue';
import { provideSeat } from './seat.js';
import type { Frame } from './frame.js';

const props = defineProps<{
  frame: Frame;
  board?: Component;
  label?: (option: never) => string | undefined;
  // From src/ui/coverage.ts; a game that declares none has a board that makes no move.
  coverage?: readonly string[];
  // From src/ui/PlayerStats.vue: drawn for each seat with { seat, compact } in the strip and the cards.
  playerStats?: Component;
}>();

const seat = props.frame.seat;
provideSeat(seat);

// Where Vue says an error came from: by name in development, by its error-reference code in production. Only these mean the board could not be drawn; an event handler's error leaves a board that drew.
const DRAWING = new Set(['setup function', 'render function', 'https://vuejs.org/error-reference/#runtime-0', 'https://vuejs.org/error-reference/#runtime-1']);
const failed = shallowRef<string | null>(null);
const BoardBoundary = defineComponent((_, { slots }) => {
  onErrorCaptured((error, _instance, info) => {
    if (!DRAWING.has(info)) return;
    failed.value = error instanceof Error ? error.message : String(error);
    return false;
  });
  return () => slots.default?.();
});

// The result waits for the board to play back the moves that led to it.
const ending = computed(() => {
  const ended = props.frame.ending;
  if (ended === null || seat.holding !== null) return null;
  if (ended.winners.length === 0) return 'The game is over.';
  return `The game is over. ${ended.winners.length === 1 ? 'Seat' : 'Seats'} ${ended.winners.join(' and ')} won.`;
});

const colourOf = useSeatColors();
const players = computed<Player[]>(() => (props.frame.roster?.players ?? []).map(({ seat: number, name }) => ({ seat: number, name, color: colourOf(number) })));
// The shell marks a viewer who holds no seat with -1.
const viewerSeat = computed(() => {
  const viewer = props.frame.roster?.viewer;
  return typeof viewer === 'number' ? viewer : -1;
});
const panelToken = computed(() => players.value.find((player) => player.seat === viewerSeat.value) ?? null);
// Only from a view sent for this viewer with this seat at the table: never the last viewer's, nor one from before the seat joined.
function statsShown(shown: number): boolean {
  const sentUnder = props.frame.viewRoster;
  if (seat.view === null || sentUnder === null || sentUnder.viewer !== props.frame.roster?.viewer) return false;
  return sentUnder.players.some((listed) => listed.seat === shown);
}

// The game's stats for one seat. Stats that threw while drawing say so in their place and draw again with the next view; the rest of the page stays.
const SeatStats = defineComponent({
  props: { seat: { type: Number, required: true }, compact: { type: Boolean, required: true } },
  setup(stats) {
    const broke = shallowRef<string | null>(null);
    watch(() => seat.view, () => {
      broke.value = null;
    });
    onErrorCaptured((error, _instance, info) => {
      if (!DRAWING.has(info)) return;
      broke.value = error instanceof Error ? error.message : String(error);
      console.error(`[boardsmith] src/ui/PlayerStats.vue threw while drawing a seat's stats: ${broke.value}`);
      return false;
    });
    return () => {
      if (!statsShown(stats.seat)) return null;
      if (broke.value === null) return h(props.playerStats!, { seat: stats.seat, compact: stats.compact });
      const said = 'The stats could not be drawn.';
      // Styled inline: a component defined here gets none of this file's scoped styles.
      const style = { color: 'var(--bsg-danger)' };
      return stats.compact ? h('span', { style, role: 'img', 'aria-label': said, title: said }, '!') : h('span', { style }, said);
    };
  },
});
const mayAct = computed(() => seat.moves.some((offer) => offer.available));

const covered = computed(() => new Set(props.coverage ?? []));
// A playback greys every move, so while it holds, any move the board does not make keeps the panel open on its reason.
const uncovered = computed(
  () => seat.moves.some((offer) => (offer.available || seat.holding !== null) && !covered.value.has(offer.move)) || (seat.making !== null && !covered.value.has(seat.making.move)),
);
const forced = computed(() => props.board === undefined || failed.value !== null || uncovered.value);
// A failed board gets another try, drawn afresh, with each view or a new board.
const tries = ref(0);
// A board that failed or was replaced can no longer end its playback.
watch([failed, () => props.board], ([broke, board], [, before]) => {
  if (broke !== null || board !== before) seat.release();
});
watch([() => seat.view, () => props.board], () => {
  if (failed.value === null) return;
  failed.value = null;
  tries.value += 1;
});

// Always in the page, so a screen reader hears its first message.
const connection = computed(() => hostConnectionNote(props.frame.hostBar.chrome)?.title ?? '');

// Over the board: a refusal only while the panel, which shows it too, is closed.
function notices(panelShown: boolean): { readonly text: string; readonly role: 'status' | 'alert'; readonly tone: string }[] {
  return [
    ...(ending.value === null ? [] : [{ text: ending.value, role: 'status' as const, tone: 'ending' }]),
    ...(seat.error === null || panelShown ? [] : [{ text: seat.error, role: 'alert' as const, tone: 'error' }]),
  ];
}

const layout = useLayoutSize();
const sidebarRail = ref(false);
const mobileExpanded = ref(false);
// The log the page first shows is not news; lines after it are, until the log is in front of the player: the phone menu opened to it, or the sidebar showing it.
const sidebarShowsLog = ref(true);
const logShown = computed(() => (layout.isCompact.value ? mobileExpanded.value : sidebarShowsLog.value));
const seenLog = ref<number | null>(null);
watch(
  [() => props.frame.log.length, () => seat.view !== null, logShown],
  ([lines, viewed, shown]) => {
    if (seenLog.value === null) seenLog.value = viewed ? lines : null;
    else seenLog.value = shown ? lines : Math.min(seenLog.value, lines);
  },
  { immediate: true },
);
const logUnread = computed(() => (seenLog.value === null ? 0 : props.frame.log.length - seenLog.value));
</script>

<template>
  <div class="bs-stepped-page">
    <PlayShell
      v-model:sidebar-rail="sidebarRail"
      v-model:mobile-expanded="mobileExpanded"
      :players="players"
      :player-seat="viewerSeat"
      :may-act="mayAct"
      :panel-token="panelToken"
      :is-compact="layout.isCompact.value"
      :host-chrome="frame.hostBar.chrome"
      :action-panel-forced="forced"
      :action-panel-seed="frame.actionPanelSeed"
      :log-unread="logUnread"
      drawer-name="Players and log"
      @host-action="frame.hostBar.choose"
    >
      <template #board-notice="{ panelShown }">
        <p class="bs-stepped-page__notice bs-stepped-page__notice--connection" aria-hidden="true">{{ connection }}</p>
        <p v-for="notice in notices(panelShown)" :key="notice.tone" class="bs-stepped-page__notice" :class="`bs-stepped-page__notice--${notice.tone}`" :role="notice.role">{{ notice.text }}</p>
      </template>
      <template #board>
        <BoardBoundary v-if="board && failed === null" :key="tries"><component :is="board" /></BoardBoundary>
        <ViewFields v-else :data="seat.view?.data" :failed="failed" />
      </template>
      <template v-if="playerStats" #player-strip-extra="{ player }">
        <SeatStats :seat="player.seat" :compact="true" />
      </template>
      <template v-if="playerStats" #player-stats="{ player }">
        <SeatStats :seat="player.seat" :compact="false" />
      </template>
      <template #controls><ControlsMenu /></template>
      <template #action-panel><ActionPanel :label="label" /></template>
      <template #sidebar-extra="{ rail }">
        <MessageLog v-if="frame.log.length > 0" :lines="frame.log" :rail="rail" :unread="logUnread" @shown="sidebarShowsLog = $event" />
      </template>
    </PlayShell>
    <!-- Outside the shell, which the phone menu makes inert, so a screen reader hears the connection change whatever is open. -->
    <p class="sr-only" role="status" data-testid="bs-stepped-connection">{{ connection }}</p>
  </div>
</template>

<style scoped>
.bs-stepped-page {
  font-family: var(--bsg-font);
  color: var(--bsg-ink);
  background: var(--bsg-bg);
}

.bs-stepped-page__notice {
  margin: 0;
  padding: var(--bsg-s2) var(--bsg-s4);
  background: var(--bsg-surface);
}

.bs-stepped-page__notice--connection:empty {
  padding: 0;
}

.bs-stepped-page__notice--ending {
  font-weight: 600;
}

.bs-stepped-page__notice--error {
  color: var(--bsg-danger);
}

</style>

<style scoped src="../../ui/components/sr-only.css"></style>
