<script setup lang="ts">
// ShufflewickPub's world e2e specs select on this file's data-testids, so keep their names; classes are free to change.
import { computed, inject, nextTick, onScopeDispose, ref, useSlots, watch, watchEffect } from 'vue';
import ActionPanel, { type AwaitingPlayer } from './auto-ui/ActionPanel.vue';
import GameHistory, { type HistoryMessage } from './GameHistory.vue';
import PlayersPanel, { type Player, type PlayerColorMark } from './PlayersPanel.vue';
import PlayerToken from './PlayerToken.vue';
import PhoneStrip from './PhoneStrip.vue';
import SidebarFooter from './SidebarFooter.vue';
import HostNotice from './HostNotice.vue';
import { SHORT_LANDSCAPE_PHONE, hostConnectionNote, type ActionsState, type HostBarItem } from './shellBar.js';
import type { HostAction, HostChrome } from '../hostChrome.js';
import { handleEscape } from '../utils/escape.js';
import { GAME_CONTEXT_KEYS } from '../composables/useGameContext.js';
import { tryUseBoardInteraction } from '../composables/useBoardInteraction.js';
import { useDrawnBoardElements } from '../composables/useDrawnBoardElements.js';
import { useActionPanel } from '../composables/actionPanel.js';
import { boardTakesPick } from './auto-ui/action-panel-helpers.js';
import { panelFinishesPick } from '../composables/actionControllerHelpers.js';
import { holdInert } from '../composables/inertHold.js';
import type { EnrichedActionMetadata } from '../composables/useActionControllerTypes.js';

/** What the adapter has to say about its own connection, on whichever axis it
 *  has. A table's is socket health; a world's is an attachment lifecycle. The
 *  two state machines are deliberately NOT merged -- only the indicator is. */
export interface PlayConnection {
  /** A class name for the dot. The adapter's vocabulary, not this component's. */
  tone: string;
  /** What a person reading the dot is told. */
  title: string;
}

/** Where the phone strip puts `#player-strip-extra`: beside each token, or below it so more seats fit in the row. */
export type PhoneStripExtra = 'beside' | 'below';

const props = withDefaults(defineProps<{
  /** Every seat the chrome draws a row for. */
  players: Player[];
  /** The viewer's own seat; -1 for a spectator. */
  playerSeat: number;
  /**
   * Every seat that has to act right now, the viewer's own included, when the
   * backend HAS a turn. See `PlayersPanel.dueSeats`. A world never sets this.
   */
  dueSeats?: readonly number[];
  /** Who is here right now, three-valued. See `PlayersPanel.presentSeats`. */
  presentSeats?: readonly number[] | null;
  /** Whether the seat card carries the shell's own turn-status sentence. */
  showTurnStatus?: boolean;
  /** The colour treatments each seat card carries. See `PlayersPanel.playerColorMarks`. */
  playerColorMarks?: readonly PlayerColorMark[];

  /** The lines the log shows, oldest first, or null for a backend that keeps no log, such as a real-time match. */
  messages: HistoryMessage[] | null;
  /** The line number of `messages[0]`, once a game prunes its log. See `GameHistory`. */
  messageOffset?: number;
  /** What the log says when it is empty, if "No activity yet" would be a lie.
   *  A world's log is a live tail, not a history. */
  logEmptyText?: string;
  /** How many lines arrived since the player last looked, for the mobile badge. */
  unreadLogCount?: number;

  /** May this viewer act right now? See the header: this is not `isMyTurn`. */
  mayAct: boolean;
  /** The actions the backend enumerated for this seat. Required for the enumerated panel, unused when `#action-panel` is filled. */
  availableActions?: string[];
  /** Those actions' metadata, by name. Required with `availableActions`. */
  actionMetadata?: Record<string, EnrichedActionMetadata>;
  /** Action name to why it is offered but cannot be taken. */
  disabledActions?: Record<string, string>;
  /**
   * Whether `availableActions` means "not told yet" rather than "nothing".
   *
   * A table leaves it alone: its actions arrive with the state they are about,
   * so an empty list there is the whole answer. A world's verbs arrive on a later
   * frame than the projection, and the panel has to tell a reader which of the
   * two silences it is showing.
   */
  actionsPending?: boolean;
  /** Whether the panel is showing each action's help text. */
  isActionHelpVisible?: boolean;
  /**
   * True while the board shows its error message in place of the board; the default panel then
   * lists every pick.
   */
  boardFailed: boolean;
  /** The identity token at the head of the action bar. Never absent while the
   *  bar is up: an anchor that comes and goes between phases reads as broken. */
  panelToken?: Player | null;
  /** The sentence over the action bar, when the board or a pick supplies one. */
  prompt?: string | null;
  /** Seats still to act in a simultaneous step, by name and colour -- the shape
   *  the panel names them in. A world passes none. */
  awaitingPlayers?: AwaitingPlayer[];
  /** Whose go it is, by name and colour, for the panel's own sentence. */
  currentPlayerName?: string;
  currentPlayerColor?: string;
  /** This seat's own `completed` flag for a simultaneous step. */
  completed?: boolean;
  /** Whether undo is offered right now. A world never offers it. */
  canUndo?: boolean;
  /**
   * Take the action panel away entirely (the platform's escape hatch). The same
   * flag as the adapter's own prop, relayed. The prompt survives it: a board that
   * says nothing and offers nothing is the one state the chrome must never be in.
   */
  platformActionPanelEscapeHatch?: boolean;

  /** What the adapter has to say about its connection, or null for nothing. A slow or lost connection in `hostChrome` shows over it. */
  connection?: PlayConnection | null;
  /** The board's zoom factor. */
  zoomLevel?: number;
  /** Whether the sidebar is collapsed to its rail. `v-model`. */
  sidebarRail?: boolean;
  /** The host's pick for the Action Panel, used while the player has never chosen ON or OFF themselves. */
  actionPanelSeed?: 'open' | 'closed';
  /** Whether the mobile seat strip is expanded into the full overlay. `v-model`. */
  mobileExpanded?: boolean;
  /** Whether the viewport is at the compact tier. */
  isCompact?: boolean;
  /** Hide the players panel and the action bar while a board asks (`useHideChrome`). */
  chromeHidden?: boolean;
  /**
   * Keep the action bar and `#touch-controls` at full strength and usable while the phone drawer is open, and end
   * the drawer above them, for a game that keeps running then. A tap on the backdrop still closes the drawer.
   */
  drawerLeavesControls?: boolean;
  /** Where the phone strip puts `#player-strip-extra`. Default `'beside'`. */
  phoneStripExtra?: PhoneStripExtra;
  /**
   * What the host offers in the bar this shell draws for it, or null outside a host, where the bar holds
   * only Actions and Game controls. Choosing an item emits `host-action`, except Help with a `helpUrl`, which opens it.
   */
  hostChrome?: HostChrome | null;
}>(), {
  showTurnStatus: true,
  phoneStripExtra: 'beside',
  connection: null,
  hostChrome: null,
  unreadLogCount: 0,
  zoomLevel: 1,
  sidebarRail: false,
  mobileExpanded: false,
});

const emit = defineEmits<{
  'update:sidebarRail': [value: boolean];
  'update:mobileExpanded': [value: boolean];
  undo: [];
  'host-action': [action: HostAction];
}>();

defineSlots<{
  /** The adapter's header band, above the stage. */
  header(): unknown;
  /** The game's board. One render path, reached through the registry -- there is
   *  deliberately no second way to name it. */
  board(): unknown;
  /** The adapter's own overlays over the board region: a table's game-over card
   *  and tutorial. Confined to the board region by construction,
   *  so none of them can cover the action bar. A status notice goes in `board-notice`. */
  'board-overlays'(): unknown;
  /** A notice in its own row above the board, outside the board's scroll, taking no room while it draws nothing. */
  'board-notice'(): unknown;
  /**
   * The game's own touch controls, such as a D-pad, along the bottom of the board area above the action bar, outside
   * the zoomed board. Taps pass through the row except on BoardSmith's touch controls and any element that sets
   * `pointer-events: auto`. The board gets room to scroll clear of them.
   */
  'touch-controls'(): unknown;
  /** Whatever the adapter puts under the seat list. */
  'sidebar-extra'(): unknown;
  /** The game's per-seat content, on the card's info column. */
  'player-stats'(props: { player: Player }): unknown;
  /** The game's per-seat content, under the identity token. */
  'player-token-extra'(props: { player: Player }): unknown;
  /** The game's per-seat content, under each token in the rail and beside it in the phone strip. */
  'player-strip-extra'(props: { player: Player }): unknown;
  /** The controls menu, in the phone's menu bar and the sidebar's footer. Its contents are the
   *  adapter's: a table's carries undo, hints and the tutorial. */
  controls(): unknown;
  /** Replace the action panel wholesale. `boardFailed` is true while the board shows
   *  its error message, so a pick cannot be handed to the board. */
  'action-panel'(props: { boardFailed: boolean }): unknown;
  /** Whatever the adapter puts after the panel — a table's time-travel banner. */
  'actionbar-extra'(): unknown;
  /**
   * The adapter's debug surface. A SHARED INTERFACE AND PLACEMENT, not a shared
   * component: a table's tabs are action history, time travel, state search and
   * rewind, and a world's are resident partitions, the dirty set, the schedule
   * queue and clock skew. Merging them would produce four dead tabs.
   */
  debug(): unknown;
}>();

const railed = computed({
  get: () => props.sidebarRail,
  set: (value: boolean) => emit('update:sidebarRail', value),
});
// A short landscape phone has no height for the full sidebar, so it always gets the rail; a short desktop window keeps the choice.
const shortLandscape = ref(false);
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  const query = window.matchMedia(SHORT_LANDSCAPE_PHONE);
  const read = () => { shortLandscape.value = query.matches; };
  read();
  query.addEventListener('change', read);
  onScopeDispose(() => query.removeEventListener('change', read));
}
const railDrawn = computed(() => !props.isCompact && (railed.value || shortLandscape.value));
const expanded = computed({
  get: () => props.mobileExpanded,
  set: (value: boolean) => emit('update:mobileExpanded', value),
});
watch(() => props.isCompact, (compact) => {
  if (!compact && expanded.value) expanded.value = false;
});

const slots = useSlots();
const actionController = inject(GAME_CONTEXT_KEYS.actionController, undefined);
if (!slots['action-panel'] && (!actionController || !props.availableActions || !props.actionMetadata)) {
  throw new Error(
    'PlayShell has no action panel to show: the enumerated action panel needs the action controller and the ' +
    'availableActions and actionMetadata props. Mount it inside GameShell or WorldShell, which provide them, ' +
    'or fill the #action-panel slot with a panel of your own, as RealtimeShell does.',
  );
}

const boardInteraction = tryUseBoardInteraction();
// Confirm, Skip, Done and any candidate the board does not offer are reachable only from the panel, so it shows for them.
const onlyThePanelAnswers = computed(() => {
  if (!actionController) return false;
  if (actionController.awaitingConfirmation.value) return true;
  const pick = actionController.currentPick.value;
  if (!pick) return false;
  if (!boardInteraction) return true;
  if (boardInteraction.isPickSurface(pick.name)) return false;
  return panelFinishesPick(pick, actionController.actionSnapshot.value?.pickSnapshots) || !boardTakesPick(pick, actionController, boardInteraction, 0);
});
const actionPanel = useActionPanel(() => props.boardFailed || onlyThePanelAnswers.value);
const panelShown = actionPanel.shown;
const panelClosable = computed(() => panelShown.value && !actionPanel.forced.value);
const customBoardMark = computed(() => actionPanel.customBoard.value || undefined);
const barHasContent = computed(() => props.mayAct || props.canUndo || (props.awaitingPlayers?.length ?? 0) > 0);
watch(() => props.actionPanelSeed, (seed) => actionPanel.seed(seed), { immediate: true });

const barWaitsOnMe = computed(() => props.mayAct && !props.completed);

const containerZoom = computed(() => (props.boardFailed ? 1 : props.zoomLevel));

const actionsAttention = computed(() => !panelShown.value && barWaitsOnMe.value);
const actionsState = computed<ActionsState>(() => ({
  name: actionsAttention.value ? 'Actions, your move' : 'Actions',
  attention: actionsAttention.value,
  expanded: panelShown.value,
}));

const actionBarEl = ref<HTMLElement | null>(null);
const barClearance = ref(0);
const barHasMoreBelow = ref(false);
watch(actionBarEl, (bar, _previous, onCleanup) => {
  if (!bar) {
    barClearance.value = 0;
    barHasMoreBelow.value = false;
    fitBoardRoom();
    return;
  }
  const measure = () => {
    barClearance.value = bar.getBoundingClientRect().height;
    fitBoardRoom();
    barHasMoreBelow.value = bar.scrollHeight - bar.scrollTop - bar.clientHeight > 1;
  };
  const observer = new ResizeObserver(measure);
  const observeAll = () => {
    observer.disconnect();
    // The border box: the bottom safe area is the bar's border, which the content box never sees change (#1611).
    observer.observe(bar, { box: 'border-box' });
    for (const el of bar.querySelectorAll('*')) observer.observe(el);
    measure();
  };
  const content = new MutationObserver(observeAll);
  content.observe(bar, { childList: true, subtree: true });
  bar.addEventListener('scroll', measure, { passive: true });
  observeAll();
  onCleanup(() => {
    observer.disconnect();
    content.disconnect();
    bar.removeEventListener('scroll', measure);
  });
}, { flush: 'post' });

const boardRegionEl = ref<HTMLElement | null>(null);

// Shrinks only out of what the player has not scrolled into: a tail shrinking under a scrolled board clamps and moves it (#1514).
const boardTail = ref(0);
function fitBoardRoom(): void {
  const region = boardRegionEl.value;
  if (!region) return;
  const covered = barClearance.value;
  const tail = Math.max(boardTail.value, parseFloat(getComputedStyle(region).paddingBottom));
  const held = region.scrollTop > 0 ? region.scrollTop + region.clientHeight - (region.scrollHeight - tail) : 0;
  boardTail.value = Math.max(covered, Math.min(boardTail.value, held));
}
watch(boardRegionEl, (region, _previous, onCleanup) => {
  if (!region) return;
  region.addEventListener('scroll', fitBoardRoom, { passive: true });
  onCleanup(() => region.removeEventListener('scroll', fitBoardRoom));
});
const sidebarEl = ref<HTMLElement | null>(null);
const actionBarFrameEl = ref<HTMLElement | null>(null);
// Closing removes focused controls and drops focus to body, so it goes to the Actions control; opening never pulls focus off the board.
watch(panelShown, async (shown) => {
  const focused = document.activeElement;
  if (shown || !(focused instanceof HTMLElement) || actionBarFrameEl.value?.contains(focused) !== true) return;
  await nextTick();
  focusActionsControl();
});
function focusActionsControl(): void {
  const controls = sidebarEl.value?.querySelectorAll<HTMLElement>('[aria-controls="bs-actionbar"]') ?? [];
  const control = [...controls].find((el) => el.closest('[inert]') === null);
  if (control) control.focus();
  else phoneStrip.value?.focusToggle();
}
watch(() => props.chromeHidden, async (hidden) => {
  const focused = document.activeElement;
  if (!hidden || !(focused instanceof HTMLElement)) return;
  // A phone keeps its menu button, and an open menu, over hidden chrome, so focus there stays.
  const staysShown = props.isCompact && (expanded.value || focused.matches('[data-testid="bs-menu-toggle"]'));
  const hidesFocus = actionBarFrameEl.value?.contains(focused) || (sidebarEl.value?.contains(focused) && !staysShown);
  if (!hidesFocus) return;
  await nextTick();
  boardRegionEl.value?.focus();
});
const zoomContainerEl = ref<HTMLElement | null>(null);
const boardSize = ref({ width: 0, height: 0 });
watch(zoomContainerEl, (board, _previous, onCleanup) => {
  if (!board) return;
  const observer = new ResizeObserver(([entry]) => {
    boardSize.value = { width: entry!.contentRect.width, height: entry!.contentRect.height };
  });
  observer.observe(board);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
const zoomFrameStyle = computed(() => containerZoom.value === 1 ? {} : {
  width: `${boardSize.value.width * containerZoom.value}px`,
  height: `${boardSize.value.height * containerZoom.value}px`,
});
const boardViewportEl = ref<HTMLElement | null>(null);
useDrawnBoardElements(boardInteraction, boardViewportEl);

// The space between the drawer's top and the controls, the controls' height above the bar, and the board's height above them.
const touchControlsEl = ref<HTMLElement | null>(null);
const drawerRoom = ref(0);
const touchClearance = ref(0);
const boardVisibleHeight = ref(0);
function measureControls(): void {
  const viewport = boardViewportEl.value?.getBoundingClientRect();
  if (!viewport) return;
  const barTop = viewport.bottom - barClearance.value;
  const controls = touchControlsEl.value?.getBoundingClientRect();
  const controlsTop = controls?.top ?? barTop;
  drawerRoom.value = controlsTop - viewport.top;
  touchClearance.value = controls && controls.height > 0 ? barTop - controlsTop : 0;
  measureBoardVisibleHeight();
}
function measureBoardVisibleHeight(): void {
  const region = boardRegionEl.value;
  if (!region) return;
  const box = region.getBoundingClientRect();
  const contentTop = box.top + region.clientTop + parseFloat(getComputedStyle(region).paddingTop);
  const covers = [touchControlsEl, actionBarEl, closeEl].flatMap((el) => {
    const cover = el.value?.getBoundingClientRect();
    return cover && cover.height > 0 ? [cover.top] : [];
  });
  boardVisibleHeight.value = Math.max(0, Math.min(box.top + region.clientTop + region.clientHeight, ...covers) - contentTop);
}
// The notice row can move a board region held at its least height without resizing it.
const boardNoticeEl = ref<HTMLElement | null>(null);
const closeEl = ref<HTMLElement | null>(null);
watch([boardViewportEl, boardRegionEl, boardNoticeEl, touchControlsEl, closeEl], (elements, _previous, onCleanup) => {
  const observer = new ResizeObserver(measureControls);
  for (const el of elements) if (el) observer.observe(el, { box: 'border-box' });
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
watch(barClearance, measureControls, { flush: 'post' });

// What the open phone drawer's scrim covers is inert, so a keyboard or switch cannot reach what it cannot see (#2036).
const boardOverlaysEl = ref<HTMLElement | null>(null);
const hostNotice = ref<InstanceType<typeof HostNotice> | null>(null);
const modalHostEl = ref<HTMLElement | null>(null);
const phoneStrip = ref<InstanceType<typeof PhoneStrip> | null>(null);
watchEffect((onCleanup) => {
  const covers = expanded.value;
  const coversControls = covers && !props.drawerLeavesControls;
  const covered = [
    ...(covers ? [hostNotice.value?.$el as HTMLElement | undefined ?? null, boardNoticeEl.value, boardRegionEl.value, boardOverlaysEl.value] : []),
    ...(coversControls ? [touchControlsEl.value, modalHostEl.value, actionBarFrameEl.value] : []),
  ].filter((el): el is HTMLElement => el !== null);
  // iOS does not focus a tapped button, so focus can still be on the board, where inert would drop it to body.
  if (covered.some((el) => el.contains(document.activeElement))) phoneStrip.value?.focusToggle();
  const releases = covered.map(holdInert);
  onCleanup(() => releases.forEach((release) => release()));
}, { flush: 'post' });
const historyPanel = ref<InstanceType<typeof GameHistory> | null>(null);

defineExpose({ boardRegionEl, zoomContainerEl, actionBarEl, historyPanel });

const sideScrollEl = ref<HTMLElement | null>(null);

// The phone drawer is display:none while shut, so lines drawn then could not scroll the log (#1122).
watch(() => props.mobileExpanded, (open) => {
  if (!open || !sideScrollEl.value) return;
  historyPanel.value?.scrollToNewest();
  sideScrollEl.value.scrollTop = sideScrollEl.value.scrollHeight;
}, { flush: 'post' });

const drawerName = computed(() => (props.messages === null ? 'Players' : 'Players and log'));
const logLines = computed(() => props.messages ?? []);
const logShown = computed(() => props.messages !== null && !railDrawn.value);
function closeDrawer(): void {
  expanded.value = false;
  nextTick(() => phoneStrip.value?.focusToggle());
}

function onSidebarKeydown(event: KeyboardEvent): void {
  if (expanded.value && !event.defaultPrevented) handleEscape(event, closeDrawer);
}

function chooseHostItem(item: HostBarItem): void {
  if (!(item === 'help' && props.hostChrome?.helpUrl)) emit('host-action', item);
  if (expanded.value) closeDrawer();
}

function toggleActionsFromMenu(): void {
  actionPanel.toggle();
  if (expanded.value) closeDrawer();
}

// The theme reads this to give the host no corner while the shell draws the host's bar.
const hostBarMark = computed(() => (props.hostChrome ? '' : undefined));

// The host carries this frame's traffic, so its trouble outranks whatever the adapter can see from inside.
const shownConnection = computed<PlayConnection | null>(() => hostConnectionNote(props.hostChrome) ?? props.connection);
const hostNoticed = computed(() => props.hostChrome?.notice !== undefined || props.hostChrome?.items.includes('reload_update') === true);
</script>

<template>
  <div
    class="game-shell__game"
    :class="{ 'chrome-hidden': chromeHidden, 'action-panel-off': !panelShown, 'action-panel-closable': panelClosable, 'drawer-leaves-controls': drawerLeavesControls }"
    :data-bs-custom-board="customBoardMark"
    :style="{ '--bsg-drawer-room': `${drawerRoom}px`, '--bsg-touch-clearance': `${touchClearance}px` }"
    :data-bs-host-bar="hostBarMark"
  >
    <div class="stage">
      <aside
        ref="sidebarEl"
        class="sidebar"
        :class="{ rail: railDrawn, 'mobile-expanded': expanded }"
        :aria-label="drawerName"
        data-testid="bs-seats"
        @keydown="onSidebarKeydown"
      >
        <button
          :hidden="shortLandscape"
          class="side-edge"
          type="button"
          :aria-label="railed ? 'Expand panel' : 'Collapse panel'"
          :aria-expanded="!railed"
          @click="railed = !railed"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 6l-6 6 6 6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>

        <PhoneStrip
          ref="phoneStrip"
          v-model:expanded="expanded"
          :players="players"
          :player-seat="playerSeat"
          :due-seats="dueSeats"
          :present-seats="presentSeats"
          :extra-beside="phoneStripExtra === 'beside'"
          :drawer-name="drawerName"
          :unread-log-count="unreadLogCount"
          :connection="shownConnection"
          :host-chrome="hostChrome"
          :has-controls="!!$slots.controls"
          :actions="actionsState"
          @choose="chooseHostItem"
          @toggle-actions="toggleActionsFromMenu"
          @controls-closed="closeDrawer"
        >
          <template v-if="$slots['player-strip-extra']" #player-strip-extra="{ player }">
            <slot name="player-strip-extra" :player="player"></slot>
          </template>
          <template #controls><slot name="controls"></slot></template>
        </PhoneStrip>

        <div ref="sideScrollEl" class="side-scroll">
          <PlayersPanel
            :players="players"
            :player-seat="playerSeat"
            :due-seats="dueSeats"
            :present-seats="presentSeats"
            :seat-strip="railDrawn"
            :show-turn-status="showTurnStatus"
            :player-color-marks="playerColorMarks"
          >
            <template #player-token-extra="{ player }">
              <slot name="player-token-extra" :player="player"></slot>
            </template>
            <template #player-stats="{ player }">
              <slot name="player-stats" :player="player"></slot>
            </template>
            <template v-if="$slots['player-strip-extra']" #player-strip-extra="{ player }">
              <slot name="player-strip-extra" :player="player"></slot>
            </template>
          </PlayersPanel>

          <slot name="sidebar-extra"></slot>

          <GameHistory
            v-if="logShown"
            ref="historyPanel"
            :messages="logLines"
            :message-offset="messageOffset"
            :empty-text="logEmptyText"
            class="sidebar-history"
          />
        </div>

        <SidebarFooter
          v-if="!isCompact"
          :chrome="hostChrome"
          :rail="railDrawn"
          :actions="actionsState"
          @choose="chooseHostItem"
          @toggle-actions="actionPanel.toggle"
        >
          <template #controls><slot name="controls"></slot></template>
        </SidebarFooter>
      </aside>

      <div ref="boardViewportEl" class="board-viewport" :style="{ '--bsg-bar-clearance': `${barClearance}px`, '--bsg-board-tail': `${boardTail}px`, '--bsg-board-visible-height': `${boardVisibleHeight}px` }">
        <span
          v-if="shownConnection"
          class="conn-dot"
          :class="shownConnection.tone"
          :title="shownConnection.title"
          data-testid="bs-connection"
          aria-hidden="true"
        ></span>
        <HostNotice v-if="hostNoticed" ref="hostNotice" :chrome="hostChrome!" @reload="emit('host-action', 'reload_update')" />
        <div v-if="$slots['board-notice']" ref="boardNoticeEl" class="board-notice"><slot name="board-notice"></slot></div>
        <main
          class="boardregion"
          id="main"
          role="main"
          tabindex="-1"
          ref="boardRegionEl"
          data-testid="bs-board"
        >
          <div class="game-shell__zoom-frame" :style="zoomFrameStyle">
            <div
              class="game-shell__zoom-container"
              ref="zoomContainerEl"
              :style="{ '--zoom-level': containerZoom }"
            >
              <slot name="board"></slot>
            </div>
          </div>
        </main>
        <div ref="boardOverlaysEl" class="board-overlays"><slot name="board-overlays"></slot></div>
        <div v-if="$slots['touch-controls']" ref="touchControlsEl" class="touch-controls"><slot name="touch-controls"></slot></div>
        <div ref="modalHostEl" class="game-shell__game-modal-host" id="bs-game-modal"></div>

        <!-- Out of flow so the bar never reflows the board (#1514), and under the board alone so it never covers the sidebar's footer (#2084). -->
        <div v-if="panelShown" ref="actionBarFrameEl" class="actionbar-frame">
          <div ref="actionBarEl" id="bs-actionbar" class="actionbar" role="region" aria-label="Actions" data-testid="bs-actionbar">
            <template v-if="barHasContent">
              <PlayerToken
                v-if="panelToken"
                class="turn-token"
                :name="panelToken.name"
                :seat="panelToken.seat"
                :color="panelToken.color"
                :out="panelToken.out !== undefined"
                :size="30"
              />
              <span v-if="platformActionPanelEscapeHatch" class="turn">
                <span class="pr">{{ prompt }}</span>
              </span>
              <template v-else>
                <slot name="action-panel" :board-failed="boardFailed">
                  <ActionPanel
                    :available-actions="availableActions!"
                    :action-metadata="actionMetadata!"
                    :is-action-help-visible="isActionHelpVisible"
                    :disabled-actions="disabledActions"
                    :actions-pending="actionsPending"
                    :is-my-turn="mayAct"
                    :completed="completed"
                    :can-undo="canUndo"
                    :messages="logLines"
                    :current-player-name="currentPlayerName"
                    :current-player-color="currentPlayerColor"
                    :awaiting-players="awaitingPlayers"
                    :board-failed="boardFailed"
                    @undo="emit('undo')"
                  />
                </slot>
                <slot name="actionbar-extra"></slot>
              </template>
            </template>
          </div>

          <div v-if="barHasMoreBelow" class="bar-more" data-testid="bs-actionbar-more" aria-hidden="true">
            <span class="bar-more__label">More
              <svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </span>
          </div>

          <!-- The bar's sibling, because the bar's scroller would clip it; it sits above the bar so it takes none of the bar's width. -->
          <button v-if="panelClosable" ref="closeEl" class="bar-close" type="button" aria-label="Close actions" data-testid="bs-actionbar-close" @click="actionPanel.close">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/></svg>
          </button>
        </div>
      </div>

      <div
        class="scrim"
        :class="{ active: expanded }"
        aria-hidden="true"
        @click="expanded = false"
      ></div>
    </div>

    <div v-if="$slots.debug" data-testid="bs-debug" data-bs-outside-modal>
      <slot name="debug"></slot>
    </div>
  </div>
</template>

<style scoped>
.game-shell__game {
  display: flex;
  flex-direction: column;
  height: 100vh; /* fallback: browsers without dvh support */
  height: 100dvh;
  position: relative;

  --bsg-panel-row: max(44px, var(--bsg-tap-min, 44px));
  --bsg-panel-gap: 8px;
  --bsg-panel-pad: 9px;

  --bsg-panel-reserved: calc(var(--bsg-panel-row) + 2 * var(--bsg-panel-pad)
                             + var(--bsg-safe-bottom));

  --bsg-panel-max: calc(2 * var(--bsg-panel-row) + var(--bsg-panel-gap)
                             + 2 * var(--bsg-panel-pad) + var(--bsg-safe-bottom));

  --bsg-panel-menu-max: var(--bsg-panel-max);

  --bsg-editor-chrome: calc(2 * var(--bsg-panel-row) + var(--bsg-panel-gap) + 1.5rem
                            + 2 * var(--bsg-panel-pad) + var(--bsg-safe-bottom));
  --bsg-editor-text-rest: calc(6 * 1.4 * 0.9rem + 18px);
  --bsg-panel-editor-max: min(calc(var(--bsg-editor-chrome) + var(--bsg-editor-text-rest)), 60dvh);

  --bsg-side-edge: 26px;
  --bsg-close-tab: 32px;
  --bsg-close-rise: 0px;

  --bsg-rail-toggle-reach: calc(var(--bsg-side-edge) / 2);
}
@media (pointer: coarse) {
  .game-shell__game {
    --bsg-side-edge: 44px;
  }
}

/* The close tab rises above the bar, so what the bar covers of the board includes it. */
.game-shell__game.action-panel-closable {
  --bsg-close-rise: var(--bsg-close-tab);
}

/* No bar, so no bottom chrome: the board keeps only the device's own safe area. */
.game-shell__game.action-panel-off {
  --bsg-panel-reserved: 0px;
}
.action-panel-off .board-viewport {
  --bsg-panel-overlap: 0px;
}
.action-panel-off .boardregion {
  padding-bottom: var(--bsg-safe-bottom);
  scroll-padding-bottom: calc(var(--bsg-safe-bottom) + var(--bsg-touch-clearance));
}

.stage {
  flex: 1;
  min-height: 0;
  display: flex;
  position: relative;
  padding: var(--bsg-safe-top) var(--bsg-safe-right) 0 var(--bsg-safe-left);
}

.sidebar {
  flex: none;
  width: clamp(220px, 22vw, 320px);
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bsg-surface);
  border-right: 1px solid var(--bsg-line);
  position: relative;
  transition: width var(--bsg-dur-base) cubic-bezier(.4, 0, .2, 1);
}

.sidebar.rail {
  width: var(--bsg-rail);
}
.sidebar.rail .side-scroll {
  padding: var(--bsg-s2) 0;
}

.side-edge {
  position: absolute;
  top: 14px;
  right: calc(-1 * var(--bsg-rail-toggle-reach) - 1px);
  z-index: 6;
}
.sidebar.rail .side-edge svg {
  transform: rotate(180deg);
}
/* A short landscape phone always gets the rail, so it has no button to widen it. */
.side-edge[hidden] {
  display: none;
}

.scrim {
  position: absolute;
  inset: 0;
  z-index: 45;
  background: rgba(0, 0, 0, .5);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--bsg-dur-base);
}
.scrim.active {
  opacity: 1;
  pointer-events: auto;
}
/* Under the touch controls and the action bar, which itself stays under game modals (#1346). */
.drawer-leaves-controls .scrim {
  z-index: 28;
}

.side-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--bsg-s3);
}

.conn-dot {
  position: absolute;
  top: calc(var(--bsg-host-corner-height) + var(--bsg-s2));
  right: var(--bsg-s2);
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bsg-away);
  z-index: 5;
  pointer-events: none;
}
.conn-dot.connected { background: var(--bsg-ok); }
.conn-dot.stale     { background: var(--bsg-warn); }
.conn-dot.connecting { background: var(--bsg-away); }
.conn-dot.slow      { background: var(--bsg-warn); }
.conn-dot.lost      { background: var(--bsg-danger); }

.board-viewport {
  flex: 1;
  min-width: 0;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  --bsg-panel-overlap: calc(max(0px, var(--bsg-bar-clearance) - var(--bsg-panel-reserved)) + var(--bsg-close-rise));
}

.boardregion {
  flex: 1;
  min-width: 0;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  overflow: auto;
  scrollbar-gutter: stable;
  container-type: inline-size;
  /* regionWidth reads the computed width as the content box, whatever a game sets globally (#1343). */
  box-sizing: content-box;
  /* Pinch and pan here are useBoardZoom's: iOS will not let a page turn its own pinch off (#1609). */
  touch-action: none;
  /* The game's own scroll is the only scroll: anchoring jumped the board when content above shrank, and a game cannot opt out (#2006). */
  overflow-anchor: none;
  padding: var(--bsg-s1);
  padding-bottom: var(--bsg-panel-reserved);
  scroll-padding-bottom: calc(max(var(--bsg-panel-max), var(--bsg-bar-clearance)) + var(--bsg-touch-clearance));
}

.boardregion::after {
  content: '';
  flex: none;
  height: calc(max(0px, var(--bsg-board-tail) - var(--bsg-panel-reserved)) + var(--bsg-touch-clearance));
}

/* No z-index here: the bar sits under a game modal and the game-over scrim (z-32) (#1346). */
.actionbar-frame {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
}

.actionbar {
  position: relative;
  z-index: 30;
  background: var(--bsg-surface);
  box-shadow: inset 0 1px 0 var(--bsg-line), var(--bsg-shadow);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  align-content: flex-start;
  gap: 8px;
  /* The stage already keeps the board viewport, and so the bar, clear of the side safe areas. */
  padding: var(--bsg-panel-pad) var(--bsg-s4);
  /* The bottom safe area is a border, not padding: a scroller shows its content through its padding (#1611). */
  border-bottom: var(--bsg-safe-bottom) solid var(--bsg-surface);
  box-sizing: border-box;
  max-height: var(--bsg-panel-max);
  min-height: var(--bsg-panel-reserved);
  overflow-y: auto;
}

.actionbar:has([data-bs-menu-level]) {
  max-height: var(--bsg-panel-menu-max);
}

.actionbar:has([data-bs-grows-panel="box"]) {
  max-height: max(var(--bsg-panel-max), var(--bsg-panel-editor-max));
}

.actionbar:has([data-bs-grows-panel="field"], [data-bs-grows-panel="choices"]) {
  max-height: max(var(--bsg-panel-max), 60dvh);
}

.bar-more {
  position: absolute;
  left: 0;
  right: 0;
  bottom: var(--bsg-safe-bottom);
  z-index: 31;
  height: 22px;
  display: flex;
  justify-content: center;
  align-items: flex-end;
  background: linear-gradient(transparent, var(--bsg-surface) 70%);
  pointer-events: none;
}
.bar-more__label {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 8px;
  border: 1px solid var(--bsg-line);
  border-bottom: none;
  border-radius: 8px 8px 0 0;
  background: var(--bsg-surface);
  color: var(--bsg-ink-2);
  font-size: 0.75rem;
  line-height: 16px;
}
.bar-more__label svg {
  width: 12px;
  height: 12px;
  stroke: currentColor;
  fill: none;
  stroke-width: 2;
}

/* Above the bar's top edge, never over the first row's last control (#1969). */
.bar-close {
  position: absolute;
  top: 0;
  right: var(--bsg-s2);
  transform: translateY(-100%);
  z-index: 31;
  width: 44px;
  height: var(--bsg-close-tab);
  display: grid;
  place-items: center;
  border: 1px solid var(--bsg-line);
  border-bottom: none;
  border-radius: 8px 8px 0 0;
  background: var(--bsg-surface);
  color: var(--bsg-ink-2);
  cursor: pointer;
}
.bar-close svg {
  width: 18px;
  height: 18px;
  stroke: currentColor;
  fill: none;
  stroke-width: 2;
}

.side-edge {
  width: var(--bsg-side-edge);
  height: var(--bsg-side-edge);
  border-radius: 50%;
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  color: var(--bsg-ink-2);
  display: grid;
  place-items: center;
  cursor: pointer;
}
/* Resting only: a scoped shadow outranks GameShell's global focus ring and would hide it (#1969). */
.side-edge:not(:focus-visible) {
  box-shadow: var(--bsg-shadow-sm);
}
.side-edge svg {
  width: 15px;
  height: 15px;
  stroke: currentColor;
  fill: none;
  stroke-width: 2;
  transition: transform var(--bsg-dur-fast);
}

.turn-token {
  margin-right: 4px;
}

.turn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 0 14px 0 4px;
  min-height: 46px;
  border-right: 1px solid var(--bsg-line);
  margin-right: 4px;
}
.turn .pr {
  font-size: 13.5px;
  color: var(--bsg-ink);
  font-weight: 600;
}

@media (width < 640px) {
  .stage {
    flex-direction: column;
  }
  .sidebar {
    position: relative;
    width: 100%;
    flex: none;
    max-height: none;
    overflow: visible;
    border-right: none;
    border-bottom: 1px solid var(--bsg-line);
    box-shadow: none;
  }
  .side-edge {
    display: none;
  }
  .game-shell__game {
    --bsg-rail-toggle-reach: 0px;
  }
  .conn-dot {
    display: none;
  }
  .side-scroll {
    display: none;
  }
  .sidebar.mobile-expanded {
    z-index: 50;
    background: var(--bsg-surface);
  }
  .sidebar.mobile-expanded .side-scroll {
    display: block;
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    max-height: 60dvh;
    overflow-y: auto;
    background: var(--bsg-surface);
    border-bottom: 1px solid var(--bsg-line);
    box-shadow: var(--bsg-shadow);
  }
  .drawer-leaves-controls .sidebar.mobile-expanded .side-scroll {
    /* Never less than a seat card: on a very short screen a usable list beats a clear D-pad. */
    max-height: min(60dvh, max(var(--bsg-drawer-room), 6rem));
  }
  .game-shell__game {
    --bsg-panel-menu-max: max(var(--bsg-panel-max), 50dvh);
  }
}

/* Half-open ranges, so a fractional width such as 639.5px still falls in exactly one tier (#1621). */
@media (640px <= width < 1024px) {
  .boardregion {
    min-height: 380px;
  }
}

@media (width >= 1024px) {
  .boardregion {
    min-height: 480px;
  }
}

/* The rail is forced on a short landscape phone, with no toggle to reach over the board. Keep in step with SHORT_LANDSCAPE_PHONE. */
@media (orientation: landscape) and (height <= 600px) and (pointer: coarse) {
  .game-shell__game {
    --bsg-rail-toggle-reach: 0px;
  }
}

@media (orientation: landscape) and (max-height: 600px) {
  .game-shell__game {
    --bsg-panel-pad: 6px;
    --bsg-panel-max: calc(var(--bsg-panel-row) + var(--bsg-panel-pad)
                          + max(var(--bsg-panel-pad), var(--bsg-safe-bottom)));
    --bsg-panel-reserved: var(--bsg-panel-max);
    --bsg-panel-menu-max: calc(2 * var(--bsg-panel-row) + var(--bsg-panel-gap) + var(--bsg-panel-pad)
                               + max(var(--bsg-panel-pad), var(--bsg-safe-bottom)));
  }

  .actionbar {
    padding-top: var(--bsg-panel-pad);
    padding-bottom: max(0px, var(--bsg-panel-pad) - var(--bsg-safe-bottom));
  }

  .boardregion {
    min-height: 0;
  }
}

.game-shell__zoom-frame {
  flex: none;
}

.game-shell__zoom-container {
  --zoom-level: 1;
  width: max-content;
  max-width: none;
  /* A transform, not zoom: browsers hit-test scaled boxes alike, and it contains position:fixed; contain: layout would stop wide boards scrolling. */
  transform: scale(var(--zoom-level));
  transform-origin: 0 0;
  --bsg-rail-toggle-overhang: calc(var(--bsg-rail-toggle-reach) / var(--zoom-level));
}

.board-notice {
  flex: none;
}

.board-overlays {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
:where(.board-overlays) > :deep(*) {
  pointer-events: auto;
}

/* Clear of the bar and its close tab; with no bar, of the bottom safe area alone. */
.touch-controls {
  position: absolute;
  left: 0;
  right: 0;
  bottom: max(calc(var(--bsg-bar-clearance) + var(--bsg-close-rise)), var(--bsg-safe-bottom));
  z-index: 29;
  pointer-events: none;
}
.touch-controls :deep(:is(.bs-touch-dpad, .bs-touch-action-button)) {
  pointer-events: auto;
}

/* contain: layout confines even a teleported position:fixed modal to this box, so a game cannot escape the board area. */
.game-shell__game-modal-host {
  position: absolute;
  inset: 0;
  bottom: var(--bsg-bar-clearance);
  z-index: 32;
  contain: layout;
  pointer-events: none;
}
.game-shell__game-modal-host > * {
  pointer-events: auto;
}

.sidebar-history {
  width: 100% !important;
  min-width: unset !important;
  border-right: none !important;
  border-top: 1px solid var(--bsg-line);
  height: auto !important;
  max-height: 300px;
  margin-top: 20px;
  border-radius: 8px;
  overflow: hidden;
}


.chrome-hidden .sidebar:not(.mobile-expanded),
.chrome-hidden .actionbar-frame {
  display: none;
}
/* A phone keeps its menu button over the hidden chrome, so the player can still reach the menu, players and log. */
@media (width < 640px) {
  /* Out of flow open or shut, so opening the menu never moves the board. */
  .chrome-hidden .sidebar {
    position: absolute;
    top: var(--bsg-safe-top);
    right: var(--bsg-safe-right);
    z-index: 50;
  }
  .chrome-hidden .sidebar.mobile-expanded {
    left: var(--bsg-safe-left);
    width: auto;
  }
  .chrome-hidden .sidebar:not(.mobile-expanded) {
    display: flex;
    width: auto;
    border: none;
    background: transparent;
  }
  /* Clear of the floating menu button. */
  .chrome-hidden :deep(.host-notice) {
    padding-right: calc(44px + 2 * var(--bsg-s3));
  }
  .chrome-hidden .sidebar:not(.mobile-expanded) :deep(.mobile-strip) {
    background: transparent;
    padding-left: 0;
  }
  .chrome-hidden .sidebar:not(.mobile-expanded) :deep(.mobile-strip__players) {
    display: none;
  }
}
.game-shell__game.chrome-hidden {
  --bsg-panel-reserved: 0px;
  --bsg-rail-toggle-reach: 0px;
}
.chrome-hidden .board-viewport {
  --bsg-panel-overlap: 0px;
}
.chrome-hidden .boardregion::after {
  height: 0;
}
</style>
