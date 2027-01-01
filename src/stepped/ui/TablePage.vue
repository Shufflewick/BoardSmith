<script setup lang="ts">
// The stepped engine's adapter onto BoardSmith's one game shell: the board, the moves, the players and the log go where every engine's do.
import { computed, defineComponent, h, onErrorCaptured, ref, shallowRef, useTemplateRef, watch, type PropType } from 'vue';
import PlayShell from '../../ui/components/PlayShell.vue';
import ControlsMenu from '../../ui/components/ControlsMenu.vue';
import ShellIcon from '../../ui/components/ShellIcon.vue';
import type { AnyTableUi } from '../../ui/define-ui.js';
import type { Player } from '../../ui/components/PlayersPanel.vue';
import { hostConnectionNote } from '../../ui/components/shellBar.js';
import { useLayoutSize } from '../../ui/composables/useLayoutSize.js';
import { useSeatColors } from '../../ui/composables/seatColors.js';
import ActionPanel from './ActionPanel.vue';
import DrawnTable from './DrawnTable.vue';
import MessageLog from './MessageLog.vue';
import ViewFields from './ViewFields.vue';
import { provideSeat } from './seat.js';
import type { Frame } from './frame.js';
import { listed } from '../words.js';
import '../../ui/components/sr-only.css';

const props = withDefaults(defineProps<{
  frame: Frame;
  // What the game's src/ui/index.ts defines, if it has one.
  ui?: AnyTableUi;
  // False from the rules' waitingMarker, in a game where every seat can always act.
  marksWaiting?: boolean;
  // Dev's "Show state, not board": the state as its fields, whatever the game draws.
  stateView?: boolean;
}>(), { ui: () => ({}), marksWaiting: true, stateView: false });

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

const colourOf = useSeatColors();
const waited = computed(() => (props.marksWaiting ? props.frame.awaiting : []));
const players = computed<Player[]>(() => (props.frame.roster?.players ?? []).map(({ seat: number }) => ({ seat: number, name: seat.nameOf(number), color: colourOf(number), waited: waited.value.includes(number) })));
// The shell marks a viewer who holds no seat with -1.
const viewerSeat = computed(() => {
  const viewer = props.frame.roster?.viewer;
  return typeof viewer === 'number' ? viewer : -1;
});
const panelToken = computed(() => players.value.find((player) => player.seat === viewerSeat.value) ?? null);
// Only from a view sent for this viewer with this seat at the table: never the last viewer's, nor one from before the seat joined.
function viewHolds(shown: number): boolean {
  const sentUnder = props.frame.viewRoster;
  if (seat.view === null || sentUnder === null || sentUnder.viewer !== props.frame.roster?.viewer) return false;
  return sentUnder.players.some((player) => player.seat === shown);
}

// What the game draws for one seat: its stats or its details. One that threw while drawing says so in its place and draws again with the next view; the rest of the page stays.
const SeatPart = defineComponent({
  props: { seat: { type: Number, required: true }, part: { type: String as PropType<'stats' | 'details'>, required: true }, compact: { type: Boolean, default: false } },
  setup(drawn, { slots }) {
    const broke = shallowRef<string | null>(null);
    watch(() => seat.view, () => {
      broke.value = null;
    });
    onErrorCaptured((error, _instance, info) => {
      if (!DRAWING.has(info)) return;
      broke.value = error instanceof Error ? error.message : String(error);
      console.error(`[boardsmith] The ${drawn.part} src/ui/index.ts gives defineUi threw while drawing seat ${drawn.seat}: ${broke.value}`);
      return false;
    });
    return () => {
      if (!viewHolds(drawn.seat)) return null;
      if (broke.value === null) return slots.default?.();
      const said = `The ${drawn.part} could not be drawn.`;
      // Styled inline: a component defined here gets none of this file's scoped styles.
      const style = { color: 'var(--bsg-danger)' };
      return drawn.compact ? h('span', { style, role: 'img', 'aria-label': said, title: said }, '!') : h('span', { style }, said);
    };
  },
});
const mayAct = computed(() => seat.moves.some((offer) => offer.available));

const ending = computed(() => {
  const ended = props.frame.ending;
  if (ended === null) return null;
  // A world that ended has no winners, and nobody lost to it.
  if (ended.winners === undefined || props.frame.world) return 'The game is over.';
  return `The game is over. ${ended.winners.length === 0 ? 'Everyone lost.' : `${listed(ended.winners.map(seat.nameOf))} won.`}`;
});

const handled = computed(() => new Set(props.ui.handles ?? []));
// A move a playback closes keeps the panel open on its reason while the board does not make it.
const closedByHold = (move: string) => seat.holding !== null && !seat.holding.open.includes(move);
const unhandled = computed(
  () => seat.moves.some((offer) => (offer.available || closedByHold(offer.move)) && !handled.value.has(offer.move)) || (seat.making !== null && !handled.value.has(seat.making.move)),
);
const drawnBoard = computed(() => (failed.value === null && !props.stateView ? props.ui.board : undefined));
const drawsTable = computed(() => drawnBoard.value === undefined && !props.stateView && seat.table !== null);
// The table BoardSmith draws makes every move whole; it stands in for a board that broke with the panel open all the same. Whether it is drawn is known only from the first view.
const forced = computed(() => (drawsTable.value ? failed.value !== null : (drawnBoard.value === undefined && seat.view !== null) || unhandled.value));
// A failed board gets another try, drawn afresh, with each view or a new board.
const tries = ref(0);
watch([() => seat.view, () => props.ui], () => {
  if (failed.value === null) return;
  failed.value = null;
  tries.value += 1;
});

// The button goes with the tip, so focus moves to the board rather than dropping to the page.
const page = useTemplateRef<HTMLElement>('page');
function dismissTip(): void {
  props.frame.dismissFirstTurnTip();
  page.value?.querySelector<HTMLElement>('#main')?.focus();
}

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
const sidebarRail = ref(props.ui.sidebarStartsCollapsed ?? false);
const mobileExpanded = ref(false);
// The log the page first shows a viewer, once any playback it came with has ended, is not news; lines after it are, until the log is in front of the player: the phone menu opened to it, or the sidebar showing it.
const sidebarShowsLog = ref(!sidebarRail.value);
const logShown = computed(() => (layout.isCompact.value ? mobileExpanded.value : sidebarShowsLog.value));
// Which lines were read, not how many: an undo can take one out from before a line not yet read.
const seenLog = shallowRef<readonly string[] | null>(null);
watch(
  [() => props.frame.writtenLog, () => seat.view !== null && seat.holding === null, logShown, () => props.frame.viewRoster?.viewer],
  ([lines, settled, shown, viewer], [, , , before]) => {
    if (seenLog.value === null || viewer !== before) seenLog.value = settled ? lines : null;
    else seenLog.value = shown ? lines : lines.slice(0, seenLog.value.reduce((read, line) => (lines[read] === line ? read + 1 : read), 0));
  },
  { immediate: true },
);
const logUnread = computed(() => (seenLog.value === null ? 0 : props.frame.writtenLog.length - seenLog.value.length));
</script>

<template>
  <div ref="page" class="bs-stepped-page">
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
        <div v-if="frame.firstTurnTip !== null" class="bs-stepped-tip" role="note" data-testid="bs-first-turn-tip">
          <ShellIcon name="tip" class="bs-stepped-tip__icon" />
          <p class="bs-stepped-tip__text"><strong class="bs-stepped-tip__mark">Tip:</strong> {{ frame.firstTurnTip }}</p>
          <button type="button" class="bs-stepped-tip__dismiss" aria-label="Dismiss tip" @click="dismissTip"><span aria-hidden="true">✕</span></button>
        </div>
        <p v-for="notice in notices(panelShown)" :key="notice.tone" class="bs-stepped-page__notice" :class="`bs-stepped-page__notice--${notice.tone}`" :role="notice.role">{{ notice.text }}</p>
      </template>
      <template #board>
        <!-- A board gone, failed or replaced or reloaded, can no longer end its playback. -->
        <BoardBoundary v-if="drawnBoard" :key="tries"><component :is="drawnBoard" @vue:before-unmount="seat.release()" /></BoardBoundary>
        <template v-else>
          <p v-if="failed !== null" class="bs-stepped-page__notice bs-stepped-page__notice--error" role="alert">The board could not be drawn, so every move is in the Action Panel. {{ failed }}</p>
          <DrawnTable v-if="drawsTable" :players="players" :colour-of="colourOf" :labels="ui.labels" />
          <ViewFields v-else-if="seat.view !== null" :data="seat.view.data" />
        </template>
      </template>
      <template v-if="ui.stats" #player-strip-extra="{ player }">
        <SeatPart :seat="player.seat" part="stats" compact><component :is="ui.stats" :seat="player.seat" :compact="true" /></SeatPart>
      </template>
      <template v-if="ui.stats" #player-stats="{ player }">
        <SeatPart :seat="player.seat" part="stats"><component :is="ui.stats" :seat="player.seat" :compact="false" /></SeatPart>
      </template>
      <template v-if="ui.details" #player-details="{ player }">
        <SeatPart :seat="player.seat" part="details"><component :is="ui.details" :seat="player.seat" /></SeatPart>
      </template>
      <template #controls><ControlsMenu :preferences="ui.preferences" /></template>
      <template #action-panel><ActionPanel :labels="ui.labels" /></template>
      <template #sidebar-extra="{ rail }">
        <MessageLog v-if="frame.log.length > 0" :lines="frame.log" :rail="rail" :unread="logUnread" @shown="sidebarShowsLog = $event" />
      </template>
    </PlayShell>
    <!-- Outside the shell, which the phone menu makes inert, so a screen reader hears the connection change whatever is open. -->
    <p class="bs-sr-only" role="status" data-testid="bs-stepped-connection">{{ connection }}</p>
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
  overflow-wrap: anywhere;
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

/* A caption on the page's own ground, where the notices and the panel have a surface; its control stays out of the host's corner. */
.bs-stepped-tip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--bsg-s2);
  padding: 0 var(--bsg-host-corner-width) 0 var(--bsg-s4);
  font-size: var(--bsg-text-sm);
  line-height: var(--bsg-line-tight);
  color: var(--bsg-ink-2);
}

.bs-stepped-tip__text {
  margin: 0;
  padding: var(--bsg-s1) 0;
}

.bs-stepped-tip__icon,
.bs-stepped-tip__mark {
  color: var(--bsg-accent);
}

</style>
