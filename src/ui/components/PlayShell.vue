<script setup lang="ts">
// ShufflewickPub's e2e specs select on this file's data-testids, so keep their names; classes are free to change.
import { computed, nextTick, onScopeDispose, provide, ref, watch, watchEffect } from 'vue';
import PlayersPanel, { type Player, type PlayerColorMark } from './PlayersPanel.vue';
import PlayerToken from './PlayerToken.vue';
import PhoneStrip from './PhoneStrip.vue';
import SidebarFooter from './SidebarFooter.vue';
import HostNotice from './HostNotice.vue';
import ShellButton from './ShellButton.vue';
import Toast from './Toast.vue';
import { SHORT_LANDSCAPE_PHONE, barButton, hostConnectionNote, noticeWaiting, type ActionsState, type HostBarItem } from './shellBar.js';
import type { HostAction, HostChrome } from '../host/format.js';
import { handleEscape } from '../utils/escape.js';
import { useActionPanel, type ActionPanelSeed } from '../composables/actionPanel.js';
import { HIDE_CHROME_KEY, createHideChrome } from '../composables/hideChrome.js';
import { MENU_COMMANDS_KEY, createMenuCommands } from '../composables/menuCommands.js';
import { holdInert } from '../composables/inertHold.js';

export interface PlayConnection {
  // A class name for the dot, in the adapter's vocabulary.
  tone: string;
  title: string;
}

/** Where the phone strip puts `#player-strip-extra`: beside each token, or below it so more seats fit in the row. */
export type PhoneStripExtra = 'beside' | 'below';

const props = withDefaults(defineProps<{
  players: Player[];
  // -1 for a spectator.
  playerSeat: number;
  playerColorMarks?: readonly PlayerColorMark[];

  mayAct: boolean;
  // Never absent while the bar is up: an anchor that comes and goes between phases reads as broken.
  panelToken?: Player | null;
  // A slow or lost connection in `hostChrome` shows over it.
  connection?: PlayConnection | null;
  sidebarRail?: boolean;
  mobileExpanded?: boolean;
  isCompact?: boolean;
  // For a game that keeps running while the phone drawer is open: its controls stay usable and the drawer ends above them.
  drawerLeavesControls?: boolean;
  phoneStripExtra?: PhoneStripExtra;
  // Null outside a host, where the bar holds only Actions and Game controls.
  hostChrome?: HostChrome | null;
  // While the board cannot offer every move the viewer has, the panel shows whatever the player chose, and no control closes it.
  actionPanelForced?: boolean;
  // The host's setting for a player who has never chosen.
  actionPanelSeed?: ActionPanelSeed | null;
  // Log lines the player has not seen, counted on the phone's menu button.
  logUnread?: number;
  // The drawer's name, such as 'Players and log' when a game puts its log beside the players.
  drawerName?: string;
}>(), {
  phoneStripExtra: 'beside',
  connection: null,
  hostChrome: null,
  sidebarRail: false,
  mobileExpanded: false,
  actionPanelForced: false,
  actionPanelSeed: null,
  logUnread: 0,
  drawerName: 'Players',
});

const emit = defineEmits<{
  'update:sidebarRail': [value: boolean];
  'update:mobileExpanded': [value: boolean];
  'host-action': [action: HostAction];
}>();

defineSlots<{
  board(): unknown;
  // Outside the board's scroll, taking no room while it draws nothing; told whether the Action Panel is shown, for what it would otherwise say.
  'board-notice'(props: { panelShown: boolean }): unknown;
  // Taps pass through the row except on BoardSmith's touch controls and elements that set `pointer-events: auto`.
  'touch-controls'(): unknown;
  'sidebar-extra'(props: { rail: boolean }): unknown;
  'player-stats'(props: { player: Player }): unknown;
  // Across the open card, under its token, name and stats.
  'player-details'(props: { player: Player }): unknown;
  // Under each token in the rail, beside it in the phone strip.
  'player-strip-extra'(props: { player: Player }): unknown;
  controls(): unknown;
  'action-panel'(): unknown;
}>();

const railed = computed({
  get: () => props.sidebarRail,
  set: (value: boolean) => emit('update:sidebarRail', value),
});
// A short landscape phone has no height for the full sidebar, so it always gets the rail; a short desktop window keeps the choice.
const shortLandscape = ref(false);
if (typeof window !== 'undefined') {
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
// A change of layout unmounts the controls drawn for the old one, and the phone layout hides the sidebar behind its menu while wider ones hide the menu.
const layout = computed(() => (props.isCompact ? 'phone' : railDrawn.value ? 'rail' : 'full'));
// Chromium drops focus from a control the new layout's CSS hides before the media query reports the change.
let focusDropped = false;
function noteFocusout(event: FocusEvent): void {
  focusDropped = event.relatedTarget === null;
}
const hasNoFocus = (el: Element | null) => el === null || el === document.body;
watch(layout, async (now) => {
  if (now !== 'phone' && expanded.value) expanded.value = false;
  if (hasNoFocus(document.activeElement) && !focusDropped) return;
  await nextTick();
  if (now === 'phone') keepPhoneFocus();
  else keepSidebarFocus();
});
function keepPhoneFocus(): void {
  const active = document.activeElement;
  if (!expanded.value && (hasNoFocus(active) || sidebarEl.value?.contains(active))) phoneStrip.value?.focusToggle();
}
function keepSidebarFocus(): void {
  const active = document.activeElement;
  if (hasNoFocus(active) || phoneStrip.value?.$el.contains(active)) focusActionsControl();
}

// Provided here, above every engine's board, so what a board can ask of the shell is the same whichever draws it.
const chrome = createHideChrome();
provide(HIDE_CHROME_KEY, chrome);
const chromeHidden = chrome.hidden;
provide(MENU_COMMANDS_KEY, createMenuCommands());

const actionPanel = useActionPanel();
watch(() => props.actionPanelSeed, (seed) => {
  if (seed !== null) actionPanel.seed(seed);
}, { immediate: true });
// Over hidden chrome the panel waits for the player to press Actions, and what they press there is not the choice they keep.
const openedOverHidden = ref(false);
watch(chromeHidden, () => { openedOverHidden.value = false; }, { flush: 'sync' });
const panelForced = computed(() => props.actionPanelForced && !chromeHidden.value);
const panelShown = computed(() => (chromeHidden.value ? openedOverHidden.value : actionPanel.shown.value || panelForced.value));
const actionsAttention = computed(() => !panelShown.value && props.mayAct);
const actionsState = computed<ActionsState>(() => ({
  name: panelForced.value ? 'Actions, kept open' : actionsAttention.value ? 'Actions, your move' : 'Actions',
  attention: actionsAttention.value,
  expanded: panelShown.value,
  forced: panelForced.value,
}));

const actionBarEl = ref<HTMLElement | null>(null);
const barClearance = ref(0);
const barHasMoreBelow = ref(false);
// How far down the bar's content the first row of a pick's choices ends: the action panel marks the choices with data-bs-panel-reach.
const panelReach = ref(0);
watch(actionBarEl, (bar, _previous, onCleanup) => {
  if (!bar) {
    barClearance.value = 0;
    barHasMoreBelow.value = false;
    panelReach.value = 0;
    fitBoardRoom();
    return;
  }
  const measure = () => {
    barClearance.value = bar.getBoundingClientRect().height;
    fitBoardRoom();
    barHasMoreBelow.value = bar.scrollHeight - bar.scrollTop - bar.clientHeight > 1;
    const first = bar.querySelector('[data-bs-panel-reach] > *');
    panelReach.value = first === null ? 0 : first.getBoundingClientRect().bottom - bar.getBoundingClientRect().top - bar.clientTop + bar.scrollTop;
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

// What the bar and its close tab cover. Shrinks only out of what the player has not scrolled into: a tail shrinking under a scrolled board clamps and moves it (#1514).
const boardTail = ref(0);
function fitBoardRoom(): void {
  const region = boardRegionEl.value;
  if (!region) return;
  const style = getComputedStyle(region);
  const covered = barClearance.value + parseFloat(style.getPropertyValue('--bsg-close-rise'));
  const tail = Math.max(boardTail.value, parseFloat(style.paddingBottom));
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
const overHidden = ref<InstanceType<typeof ShellButton> | null>(null);
// A phone keeps its menu button, and an open menu, over hidden chrome, so focus there stays.
const staysOverHidden = (focused: HTMLElement) => props.isCompact && (expanded.value || focused.matches('[data-testid="bs-menu-toggle"]'));
function focusGoes(focused: HTMLElement, hiding: boolean): boolean {
  if (focused === overHidden.value?.$el) return true;
  if (actionBarFrameEl.value?.contains(focused)) return !panelShown.value;
  return hiding && sidebarEl.value?.contains(focused) === true && !staysOverHidden(focused);
}
// Focus on what is about to go would drop to the page: the board takes it as the chrome hides, else the Actions control; opening never pulls focus off the board.
watch([panelShown, chromeHidden], async ([, hidden], [, wasHidden]) => {
  const focused = document.activeElement;
  const hiding = hidden && !wasHidden;
  if (!(focused instanceof HTMLElement) || !focusGoes(focused, hiding)) return;
  await nextTick();
  if (hiding) boardRegionEl.value?.focus();
  else focusActionsControl();
});
function focusActionsControl(): void {
  const controls = boardViewportEl.value?.parentElement?.querySelectorAll<HTMLElement>('[aria-controls="bs-actionbar"]') ?? [];
  const control = [...controls].find((el) => el.closest(chromeHidden.value ? '.sidebar, [inert]' : '[inert]') === null);
  if (control) control.focus();
  else phoneStrip.value?.focusToggle();
}
const boardViewportEl = ref<HTMLElement | null>(null);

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
  const style = getComputedStyle(region);
  const contentTop = box.top + region.clientTop + parseFloat(style.paddingTop);
  // The bottom padding is the open panel's room and its close tab's or, while it is closed, the bottom safe area (#2169).
  const contentBottom = box.top + region.clientTop + region.clientHeight - parseFloat(style.paddingBottom);
  const covers = [touchControlsEl, actionBarEl, closeEl].flatMap((el) => {
    const cover = el.value?.getBoundingClientRect();
    return cover && cover.height > 0 ? [cover.top] : [];
  });
  boardVisibleHeight.value = Math.max(0, Math.min(contentBottom, ...covers) - contentTop);
}
// The notice row can move a board region held at its least height without resizing it.
const boardNoticeEl = ref<HTMLElement | null>(null);
const closeEl = ref<HTMLElement | null>(null);
watch([boardViewportEl, boardRegionEl, boardNoticeEl, touchControlsEl, closeEl], (elements, _previous, onCleanup) => {
  const observer = new ResizeObserver(measureControls);
  // The region's content box, so a new bottom safe area while the panel is closed remeasures it (#2169).
  for (const el of elements) if (el) observer.observe(el, { box: el === boardRegionEl.value ? 'content-box' : 'border-box' });
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
watch(barClearance, measureControls, { flush: 'post' });

// What the open phone drawer's scrim covers is inert, so a keyboard or switch cannot reach what it cannot see (#2036).
const hostNotice = ref<InstanceType<typeof HostNotice> | null>(null);
const modalHostEl = ref<HTMLElement | null>(null);
const phoneStrip = ref<InstanceType<typeof PhoneStrip> | null>(null);
watchEffect((onCleanup) => {
  const covers = expanded.value;
  const coversControls = covers && !props.drawerLeavesControls;
  const covered = [
    ...(covers ? [hostNotice.value?.$el as HTMLElement | undefined ?? null, boardNoticeEl.value, boardRegionEl.value] : []),
    ...(coversControls ? [touchControlsEl.value, modalHostEl.value, actionBarFrameEl.value] : []),
  ].filter((el): el is HTMLElement => el !== null);
  // iOS does not focus a tapped button, so focus can still be on the board, where inert would drop it to body.
  if (covered.some((el) => el.contains(document.activeElement))) phoneStrip.value?.focusToggle();
  const releases = covered.map(holdInert);
  onCleanup(() => releases.forEach((release) => release()));
}, { flush: 'post' });
defineExpose({ boardRegionEl, actionBarEl });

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

// Held open, Actions says so and changes nothing.
function toggleActions(): void {
  if (chromeHidden.value) openedOverHidden.value = !openedOverHidden.value;
  else if (!panelForced.value) actionPanel.toggle();
}

function toggleActionsFromMenu(): void {
  if (panelForced.value) return;
  toggleActions();
  if (expanded.value) closeDrawer();
}

// The X goes when the panel is held open, so focus on it moves to the Actions control rather than the page.
watch(panelForced, (forced) => {
  if (!forced || !closeEl.value?.contains(document.activeElement)) return;
  nextTick(focusActionsControl);
});

// The theme reads this to give the host no corner while the shell draws the host's bar.
const hostBarMark = computed(() => (props.hostChrome ? '' : undefined));

// The host carries this frame's traffic, so its trouble outranks whatever the adapter can see from inside.
const shownConnection = computed<PlayConnection | null>(() => hostConnectionNote(props.hostChrome) ?? props.connection);
const hostNoticed = computed(() => noticeWaiting(props.hostChrome));
</script>

<template>
  <div
    class="game-shell__game"
    :class="{ 'chrome-hidden': chromeHidden, 'action-panel-off': !panelShown, 'action-panel-forced': panelForced, 'drawer-leaves-controls': drawerLeavesControls }"
    :style="{ '--bsg-drawer-room': `${drawerRoom}px`, '--bsg-touch-clearance': `${touchClearance}px`, '--bsg-panel-reach': `${panelReach}px` }"
    :data-bs-host-bar="hostBarMark"
    @focusin="focusDropped = false"
    @focusout="noteFocusout"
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
          :extra-beside="phoneStripExtra === 'beside'"
          :drawer-name="drawerName"
          :connection="shownConnection"
          :host-chrome="hostChrome"
          :has-controls="!!$slots.controls"
          :actions="actionsState"
          :log-unread="logUnread"
          @choose="chooseHostItem"
          @toggle-actions="toggleActionsFromMenu"
          @controls-closed="closeDrawer"
        >
          <template v-if="$slots['player-strip-extra']" #player-strip-extra="{ player }">
            <slot name="player-strip-extra" :player="player"></slot>
          </template>
          <template #controls><slot name="controls"></slot></template>
        </PhoneStrip>

        <div class="side-scroll" tabindex="0" role="group" :aria-label="drawerName">
          <PlayersPanel
            :players="players"
            :player-seat="playerSeat"
            :seat-strip="railDrawn"
            :player-color-marks="playerColorMarks"
          >
            <template #player-stats="{ player }">
              <slot name="player-stats" :player="player"></slot>
            </template>
            <template #player-details="{ player }">
              <slot name="player-details" :player="player"></slot>
            </template>
            <template v-if="$slots['player-strip-extra']" #player-strip-extra="{ player }">
              <slot name="player-strip-extra" :player="player"></slot>
            </template>
          </PlayersPanel>

          <slot name="sidebar-extra" :rail="railDrawn"></slot>
        </div>

        <SidebarFooter
          v-if="!isCompact"
          :chrome="hostChrome"
          :rail="railDrawn"
          :actions="actionsState"
          @choose="chooseHostItem"
          @toggle-actions="toggleActions"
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
        <!-- First in the board area, so the keyboard reaches it before the board; a phone keeps its menu button instead. -->
        <ShellButton v-if="chromeHidden && !isCompact" ref="overHidden" class="actions-over-hidden" v-bind="barButton('actions', null, actionsState)" :show-label="false" @click="toggleActions" />
        <HostNotice v-if="hostNoticed" ref="hostNotice" :chrome="hostChrome!" @reload="emit('host-action', 'reload_update')" />
        <div v-if="$slots['board-notice']" ref="boardNoticeEl" class="board-notice"><slot name="board-notice" :panel-shown="panelShown"></slot></div>
        <main
          class="boardregion"
          id="main"
          role="main"
          tabindex="-1"
          ref="boardRegionEl"
          data-testid="bs-board"
        >
          <div class="game-shell__board-content">
            <slot name="board"></slot>
          </div>
        </main>
        <div v-if="$slots['touch-controls']" ref="touchControlsEl" class="touch-controls"><slot name="touch-controls"></slot></div>
        <div ref="modalHostEl" class="game-shell__game-modal-host" id="bs-game-modal"></div>

        <!-- Out of flow so the bar never reflows the board (#1514), and under the board alone so it never covers the sidebar's footer (#2084). -->
        <div v-if="panelShown" ref="actionBarFrameEl" class="actionbar-frame">
          <div ref="actionBarEl" id="bs-actionbar" class="actionbar" role="region" aria-label="Actions" data-testid="bs-actionbar">
            <PlayerToken
              v-if="mayAct && panelToken"
              class="turn-token"
              :name="panelToken.name"
              :seat="panelToken.seat"
              :color="panelToken.color"
              :out="panelToken.out !== undefined"
              :size="30"
            />
            <slot name="action-panel"></slot>
          </div>

          <div v-if="barHasMoreBelow" class="bar-more" data-testid="bs-actionbar-more" aria-hidden="true">
            <span class="bar-more__label">More
              <svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </span>
          </div>

          <!-- The bar's sibling, because the bar's scroller would clip it; it sits above the bar so it takes none of the bar's width. -->
          <button v-if="!panelForced" ref="closeEl" class="bar-close" type="button" aria-label="Close actions" data-testid="bs-actionbar-close" @click="toggleActions">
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

    <Toast />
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
  --bsg-panel-more: 22px;

  --bsg-panel-reserved: calc(var(--bsg-panel-row) + 2 * var(--bsg-panel-pad)
                             + var(--bsg-safe-bottom));

  --bsg-panel-max: calc(2 * var(--bsg-panel-row) + var(--bsg-panel-gap)
                             + 2 * var(--bsg-panel-pad) + var(--bsg-safe-bottom));

  --bsg-side-edge: 26px;
  --bsg-close-tab: 32px;
  --bsg-close-rise: 0px;

  --bsg-rail-toggle-reach: calc(var(--bsg-side-edge) / 2);
}
@media (pointer: coarse) {
  .game-shell__game {
    --bsg-side-edge: 44px;
    --bsg-close-tab: 44px;
  }
}

/* The close tab rises above the bar, so what the bar covers of the board includes it; a panel held open has no tab. */
.game-shell__game:not(.action-panel-off, .action-panel-forced) {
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
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--bsg-s3);
}
/* Inside the area, since the frame's edges clip a ring drawn outside it. */
.side-scroll:focus-visible {
  outline: 2px solid var(--bsg-accent);
  outline-offset: -2px;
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
  /* A z-index set in a game's board never competes with the shell's own (#2193). */
  isolation: isolate;
  scrollbar-gutter: stable;
  container-type: inline-size;
  /* Content box, so the min-heights below are the board's own room, whatever a game sets globally (#1343). */
  box-sizing: content-box;
  /* The game's own scroll is the only scroll: anchoring jumped the board when content above shrank, and a game cannot opt out (#2006). */
  overflow-anchor: none;
  padding: var(--bsg-s1);
  padding-bottom: calc(var(--bsg-panel-reserved) + var(--bsg-close-rise));
  scroll-padding-bottom: calc(max(var(--bsg-panel-max), var(--bsg-bar-clearance)) + max(var(--bsg-close-rise), var(--bsg-touch-clearance)));
}

/* Touch controls sit above the close tab, so their clearance already holds the rise the padding keeps. */
.boardregion::after {
  content: '';
  flex: none;
  height: calc(max(0px, var(--bsg-board-tail) - var(--bsg-panel-reserved) - var(--bsg-close-rise)) + max(0px, var(--bsg-touch-clearance) - var(--bsg-close-rise)));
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

.bar-more {
  position: absolute;
  left: 0;
  right: 0;
  bottom: var(--bsg-safe-bottom);
  z-index: 31;
  height: var(--bsg-panel-more);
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
/* Resting only, so a focused edge shows the focus ring alone (#1969). */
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
  /* At the top of a panel taller than it, beside the panel's first line. */
  align-self: flex-start;
  margin-right: 4px;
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
}

/* Half-open ranges, so a fractional width such as 639.5px still falls in exactly one tier (#1621). */
@media (640px <= width < 1024px) {
  .boardregion {
    min-height: calc(380px - var(--bsg-close-rise));
  }
}

@media (width >= 1024px) {
  .boardregion {
    min-height: calc(480px - var(--bsg-close-rise));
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
    --bsg-panel-reserved: calc(var(--bsg-panel-row) + var(--bsg-panel-pad)
                               + max(var(--bsg-panel-pad), var(--bsg-safe-bottom)));
    /* Grows over the board rather than reflowing it, so whatever stands above a pick's choices never pushes their first row out of sight or under the More fade (#2170). */
    --bsg-panel-max: max(var(--bsg-panel-reserved), var(--bsg-panel-reach) + var(--bsg-panel-more) + var(--bsg-safe-bottom));
  }

  .actionbar {
    padding-top: var(--bsg-panel-pad);
    padding-bottom: max(0px, var(--bsg-panel-pad) - var(--bsg-safe-bottom));
  }

  .boardregion {
    min-height: 0;
  }
}

.game-shell__board-content {
  flex: none;
  /* At least the board area, so a board sized to it fills it; wrapping content wraps, and a board too wide to shrink scrolls. */
  min-width: 100%;
  width: fit-content;
  max-width: none;
  --bsg-rail-toggle-overhang: var(--bsg-rail-toggle-reach);
}

.board-notice {
  flex: none;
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



.chrome-hidden .sidebar:not(.mobile-expanded) {
  display: none;
}
/* Over a game modal too, so nothing a board draws can cover the way to every move. */
.actions-over-hidden.shell-btn {
  position: absolute;
  top: var(--bsg-s2);
  left: var(--bsg-s2);
  z-index: 33;
  background: var(--bsg-surface);
  border-color: var(--bsg-line);
}
@media not (width < 640px) {
  /* Clear of the floating Actions button. */
  .chrome-hidden .board-notice,
  .chrome-hidden :deep(.host-notice) {
    padding-left: calc(44px + 2 * var(--bsg-s2));
  }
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
/* The floating Actions button reaches over the board's corner as the sidebar's edge button does; a phone's menu button is in the other corner. */
.game-shell__game.chrome-hidden {
  --bsg-rail-toggle-reach: calc(44px + var(--bsg-s2));
}
@media (width < 640px) {
  .game-shell__game.chrome-hidden {
    --bsg-rail-toggle-reach: 0px;
  }
}
.chrome-hidden.action-panel-off .boardregion::after {
  height: 0;
}
</style>
