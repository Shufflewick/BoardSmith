<template>
  <div class="world-shell">
    <div v-if="host.hostSilent.value && !host.heardFromHost.value" class="world-shell__silent">
      <h1>{{ displayName }}</h1>
      <p>
        The page hosting this world has not sent it any state. Nothing is wrong
        with the world itself -- this frame simply has not been told about it.
      </p>
    </div>

    <div v-else-if="host.phase.value === 'refused'" class="world-shell__refused" role="alert">
      <h1>{{ worldTitle }}</h1>
      <p>{{ host.notice.value ?? 'This world did not let you in.' }}</p>
    </div>

    <div v-else-if="host.view.value === null" class="world-shell__waiting">
      <h1>{{ worldTitle }}</h1>
      <p>Looking around…</p>
    </div>

    <PlayShell
      v-else
      :players="play.players.value"
      :player-seat="host.seat.value ?? -1"
      :present-seats="host.presence.value"
      :messages="play.messages.value"
      :message-offset="play.messageOffset.value"
      :log-empty-text="LOG_EMPTY_TEXT"
      :may-act="play.mayAct.value"
      :available-actions="play.availableActions.value"
      :action-metadata="play.actionMetadata.value"
      :disabled-actions="disabledActions"
      :is-action-help-visible="isActionHelpVisible"
      :actions-pending="host.offersPending.value"
      :board-failed="boardFailed"
      :panel-token="panelToken"
      :prompt="actionController.currentPick.value?.prompt"
      :connection="connectionIndicator"
      v-model:sidebar-rail="sidebarRail"
      v-model:action-bar-minimized="actionBarMinimized"
      :chrome-hidden="hideChrome.hidden.value"
      :action-bar-opens-for-actions="props.actionBarOpensForActions"
      v-model:mobile-expanded="mobileExpanded"
      :is-compact="isCompact"
    >
      <template v-if="host.phase.value === 'lost' || host.recovering.value" #board-overlays>
        <p v-if="host.phase.value === 'lost'" class="world-shell__lost" role="alert">
          {{ host.notice.value ?? 'The connection to this world dropped. This is the last view it sent.' }}
        </p>
        <p v-else class="world-shell__recovering" role="status">
          Checking what became of something you sent before this page reloaded…
        </p>
      </template>

      <template #controls>
        <ControlsMenu class="actionbar-controls" :has-action-help="hasHelpToShow" :preferences="preferences" :panel-preference="panelPreference" :commands="menuCommands.commands.value" />
      </template>

      <template #board>
        <BoardErrorBoundary v-if="boardHostReady && boardComponent" ref="boardBoundary" :state="boardProps.gameView" :board="boardComponent">
          <component :is="boardComponent" v-bind="boardProps" />
        </BoardErrorBoundary>
        <div v-else-if="boardHostReady" class="empty-game-area">
          <p>No board to render. Mark one UI with defaultUI() in src/ui/uis.ts.</p>
        </div>
      </template>
    </PlayShell>

    <DisabledReasonTooltip />
    <Toast />
    <!-- A toast inserted with its text already in it is often not read, so refusals and notices are also said here (#1464). -->
    <LiveRegions :polite="liveRegion.polite.value" :assertive="liveRegion.assertive.value" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useWorldHost } from './useWorldHost.js';
import { provideWorldSeat, useWorldSeat } from './useWorldSeat.js';
import PlayShell, { type PlayConnection } from '../components/PlayShell.vue';
import Toast from '../components/Toast.vue';
import LiveRegions from '../components/LiveRegions.vue';
import ControlsMenu from '../components/ControlsMenu.vue';
import { useActionBarStart } from '../composables/actionBarStart.js';
import BoardErrorBoundary from '../components/BoardErrorBoundary.vue';
import DisabledReasonTooltip from '../components/helpers/DisabledReasonTooltip.vue';
import { resolveUiComponent, type GameUIRegistry } from '../game-uis.js';
import { useLayoutSize } from '../composables/useLayoutSize.js';
import type { PlayerPreferences } from '../player-preferences.js';
import { worldBoardProps } from '../board-props.js';
import { createBoardInteraction } from '../composables/useBoardInteraction.js';
import { useToast } from '../composables/useToast.js';
import { applyTheme } from '../theme.js';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';
import { actionHelpPreference, hasActionHelp } from '../composables/actionHelp.js';

const props = withDefaults(defineProps<{
  /**
   * The game's UI registry, from `src/ui/uis.ts` -- the same one a table
   * declares, and the reason `WorldShell` no longer takes a single `ui`
   * component with a hand-rolled prop bag.
   *
   * A world had no registry because (said `validate.ts`) it had "no turn, no
   * flow position and no action table to switch boards over". #169 gave it an
   * action table, so the reason expired. A world renders the registry's
   * `defaultUI()` entry and nothing else: it has no dev UI switcher, so its
   * `devUI()` entries never show (#896).
   */
  uis: GameUIRegistry;
  /** What to call this game before the host has said what this world is called. */
  displayName: string;
  /** Origins allowed to talk to this frame. See `GameShellInit.isOriginAllowed`. */
  trustedOrigins?: string[];
  /** Start with the action bar collapsed; see GameShell's prop of the same name for when a game may (#1439, #1826). */
  actionBarStartsCollapsed?: boolean;
  /** Whether a question opens the bar the player put down (#1519). Default true; see GameShell's prop of the same name. */
  actionBarOpensForActions?: boolean;
  /** Start with the player sidebar collapsed to its rail; the player can still open it (#1529). */
  sidebarStartsCollapsed?: boolean;
  /** The game's own player preferences from `definePlayerPreferences`, listed in the controls menu (#1443). */
  preferences?: PlayerPreferences;
}>(), {
  actionBarOpensForActions: true,
});

const LOG_EMPTY_TEXT = 'Nothing has been said since you arrived';

const host = useWorldHost({ trustedOrigins: props.trustedOrigins });
const toast = useToast();

const seat = useWorldSeat({ host, boardInteraction: createBoardInteraction() });
provideWorldSeat(seat);
const { play, controller: actionController, disabledActions, menuCommands, hideChrome, announcer, liveRegion } = seat;

const layout = useLayoutSize();
const { isCompact } = layout;

const boardProps = computed(() => worldBoardProps(seat, layout, host));

const worldTitle = computed(() => host.worldName.value ?? props.displayName);

const boardComponent = computed(() => resolveUiComponent(props.uis, '', false, layout.formFactor.value));

// Watch errorTick, not lastError: a repeated identical refusal leaves the message unchanged and would be dropped.
watch(actionController.errorTick, () => {
  const refusal = actionController.lastError.value;
  if (!refusal) return;
  toast.show(refusal, { type: 'error', duration: 5000 });
  announcer.announce(refusal, { assertive: true });
});

watch(actionController.holdNotice, (notice) => {
  if (!notice) return;
  toast.info(notice.reason, 5000);
  announcer.announce(notice.reason);
});

watch(host.recoveryNotice, (notice) => {
  if (notice === null) return;
  toast.show(notice, { type: 'info', duration: 8000 });
  announcer.announce(notice);
});

const panelToken = computed(() => play.myPlayer.value ?? null);

const isActionHelpVisible = actionHelpPreference().use('actionHelp');
const hasHelpToShow = computed(() => hasActionHelp(play.availableActions.value, play.actionMetadata.value, actionController.currentActionMeta.value?.help));

const connectionIndicator = computed<PlayConnection | null>(() => {
  if (host.phase.value === 'watching') return null;
  if (host.phase.value === 'lost') {
    return { tone: 'lost', title: 'The connection to this world dropped.' };
  }
  return { tone: 'attaching', title: 'Attaching to this world…' };
});

const sidebarRail = ref(props.sidebarStartsCollapsed);
const { actionBarMinimized, panelPreference, seed: seedActionPanel } = useActionBarStart(props.actionBarStartsCollapsed, props.preferences);
watch(host.actionPanelSeed, seedActionPanel);
const mobileExpanded = ref(false);

// Vue resolves a Teleport target at mount, so the board waits a tick after PlayShell renders #bs-game-modal (#204).
const boardHostReady = ref(false);
const boardBoundary = ref<InstanceType<typeof BoardErrorBoundary> | null>(null);
const boardFailed = computed(() => boardBoundary.value?.failed ?? false);
const chromeDrawn = computed(() => host.view.value !== null && host.phase.value !== 'refused');
watch(
  chromeDrawn,
  async (drawn) => {
    boardHostReady.value = false;
    if (!drawn) return;
    await nextTick();
    boardHostReady.value = chromeDrawn.value;
  },
  { immediate: true },
);

syncReducedMotionClass();

onMounted(() => {
  applyTheme();
  host.start();
});
onUnmounted(() => {
  host.stop();
});

defineExpose({ host });
</script>

<style scoped>
.world-shell {
  min-height: 100vh;
  min-height: 100dvh;
  box-sizing: border-box;
  font-family: var(--bsg-font);
  background: var(--bsg-bg);
  color: var(--bsg-ink);
}

.world-shell__silent,
.world-shell__refused,
.world-shell__waiting {
  max-width: 42rem;
  margin: 0 auto;
  padding: calc(1rem + var(--bsg-safe-top)) calc(1rem + var(--bsg-safe-right))
           calc(1rem + var(--bsg-safe-bottom)) calc(1rem + var(--bsg-safe-left));
}

.world-shell__lost,
.world-shell__recovering {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 20;
  margin: 0;
  padding: 0.75rem 1rem;
  background: var(--bsg-surface);
  color: var(--bsg-ink);
}
.world-shell__lost {
  background: color-mix(in srgb, var(--bsg-warn) 25%, var(--bsg-surface));
}

.empty-game-area {
  padding: 2rem;
  color: var(--bsg-ink-2);
}
</style>
