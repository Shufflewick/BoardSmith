<script setup lang="ts">
/// <reference types="vite/client" />
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useFrameSafeArea } from './use-frame-safe-area.js';
import type { DevHostConfig, DevOptionDef } from './config-types.js';
import type { HostOutbound } from './multiplayer-host.js';
import Toast from '../../ui/components/Toast.vue';
import GameOptionField from './GameOptionField.vue';
import StartLobby from './StartLobby.js';
import type { StartLobbyView } from './start-lobby.js';
import { useToast } from '../../ui/composables/useToast.js';
import { applyTheme } from '../../ui/theme.js';
import { readDevtoolsSnapshot } from '../../ui/components/GameShell.devtools.js';
import { loadDevClientId, loadLobbyClientId, LOBBY_DUPLICATE_TAB, TABLE_CLIENT_KEY } from './dev-client-id.js';
import { DEV_HOST_WS_PATH } from './socket-path.js';
import { applyViewPatch } from '../../session/view-patch.js';
import type { SeatView } from '../../session/utils.js';
import {
  TABLE_HOST_SOURCE,
  TABLE_PAGE_SOURCE,
  type DevHostMessage,
  type DevPageMessage,
  type TableHostMessage,
  type TableHostMessageOf,
  type TablePageMessage,
} from '../../ui/tableProtocol.js';
import { useMenuDismiss } from './use-menu-dismiss.js';
import { handleEscape } from '../../ui/utils/escape.js';
import { getDisplayFromValue } from '../../ui/composables/actionControllerHelpers.js';

const props = defineProps<{ config: DevHostConfig }>();
const cfg = props.config;

let clientId = cfg.startLobby ? loadLobbyClientId(TABLE_CLIENT_KEY, 'c') : loadDevClientId(TABLE_CLIENT_KEY, 'c');
const startLobby = ref<StartLobbyView | null>(null);
// The game numbers its requests from req-0 on each load, so the host answers only the load that asked (#1041).
const loadId = `l-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;

interface SeatInfo {
  seat: number;
  held: boolean;
  mine: boolean;
  name: string;
  color?: string;
  connected: boolean;
  bot: boolean;
  playerOptions: Record<string, unknown>;
}
const connected = ref(false);
const seats = ref<SeatInfo[]>([]);
const mySeat = ref<number | null>(null);
const errorMsg = ref<string | null>(null);
const rulesReloading = ref(false);
const followActive = ref(false);
const uiOptions = ref<string[]>([]);
const selectedUi = ref('');

const nameInput = ref('');
const colorInput = ref<string | undefined>(undefined);

const declaredOptionDefaults = Object.fromEntries(cfg.gameOptions.map((o) => [o.id, o.default]));
const appliedOptions = ref<Record<string, unknown>>({ ...declaredOptionDefaults });
const optionSelection = ref<Record<string, unknown>>({ ...declaredOptionDefaults });
const dealOptionsInput = ref<Record<string, unknown>>({ ...declaredOptionDefaults });
const presetSelection = ref('');
let appliedOptionsKey = '';

// Reset only when the host's selection changed, so a rebroadcast does not wipe an edit the player has not applied.
function onAppliedOptions(applied: Record<string, unknown>): void {
  const key = JSON.stringify(applied);
  if (key === appliedOptionsKey) return;
  appliedOptionsKey = key;
  appliedOptions.value = { ...declaredOptionDefaults, ...applied };
  optionSelection.value = { ...appliedOptions.value };
  dealOptionsInput.value = { ...appliedOptions.value };
  presetSelection.value = '';
}

function onPresetSelect(): void {
  const preset = cfg.presets.find((p) => p.name === presetSelection.value);
  if (!preset) return;
  optionSelection.value = { ...optionSelection.value, ...preset.options };
}

function applyLobbyOptions(): void {
  errorMsg.value = null;
  // Send only set or defaulted keys: an option with no default seeds undefined, which fails validation or reaches the start op.
  const gameOptions = Object.fromEntries(
    Object.entries(optionSelection.value).filter(([, value]) => value !== undefined),
  );
  const message: Record<string, unknown> = { type: 'configure', gameOptions };
  if (presetSelection.value) message.preset = presetSelection.value;
  wsSend(message);
  // Sent once: a later Apply sending it again would set the seats up over what was changed since.
  presetSelection.value = '';
}

const seatOptionDefs = cfg.playerOptions.filter((o) => o.type !== 'color');
const seatOptionEdits = ref<Array<Record<string, unknown>>>([]);
let seatOptionsKey = '';

function onSeatOptions(lobbySeats: SeatInfo[]): void {
  const held = lobbySeats.map((s) => s.playerOptions);
  const key = JSON.stringify(held);
  if (key === seatOptionsKey) return;
  seatOptionsKey = key;
  seatOptionEdits.value = held.map((values) => ({ ...values }));
}

function giveExclusive(opt: (typeof seatOptionDefs)[number], seat: number): void {
  seatOptionEdits.value.forEach((values, index) => {
    if (index === seat - 1) values[opt.id] = opt.choices?.[0]?.value;
    else delete values[opt.id];
  });
}

function applySeatOptions(): void {
  errorMsg.value = null;
  wsSend({ type: 'setPlayerOptions', playerOptions: seatOptionEdits.value });
}

const toast = useToast();
const restartConfirming = ref(false);
let restartConfirmTimer: ReturnType<typeof setTimeout> | null = null;
const pendingRestart = ref(false);

const dealtFrom = ref<string | null>(null);
const dealSeedInput = ref('');
const dealPlayersInput = ref(cfg.playerCount);
watch(() => seats.value.length, (count) => {
  dealPlayersInput.value = count;
});

function dealFromSeed(): void {
  errorMsg.value = null;
  const deal = { seed: dealSeedInput.value, playerCount: dealPlayersInput.value };
  if (cfg.gameOptions.length === 0) return restartGame(deal);
  const gameOptions = Object.fromEntries(Object.entries(dealOptionsInput.value).filter(([, value]) => value !== undefined));
  restartGame({ ...deal, gameOptions });
}

function restartGame(deal?: { seed: string; playerCount: number; gameOptions?: Record<string, unknown> }): void {
  pendingRestart.value = true;
  dealtFrom.value = null;
  wsSend({ type: 'restart', ...deal });
}

function handleNewGameClick(): void {
  if (!restartConfirming.value) {
    restartConfirming.value = true;
    restartConfirmTimer = setTimeout(cancelRestartConfirm, 5000);
  } else {
    cancelRestartConfirm();
    restartGame();
  }
}

function cancelRestartConfirm(): void {
  if (restartConfirmTimer !== null) clearTimeout(restartConfirmTimer);
  restartConfirmTimer = null;
  restartConfirming.value = false;
}

function canTake(seat: SeatInfo): boolean {
  return !(seat.held && seat.connected);
}
const takenColors = computed(
  () => new Set(seats.value.filter((s) => s.color && !s.mine).map((s) => s.color as string)),
);
const colorsShared = computed(() => cfg.colorPalette.length < seats.value.length);

let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let closedByUs = false;
// A tab left open across a server restart reloads as a new page, so the dropped run is kept in sessionStorage for one load (#416).
const DROPPED_RUN_KEY = 'boardsmith:dev-run-left';
let joinedRunId: string | null = sessionStorage.getItem(DROPPED_RUN_KEY);
sessionStorage.removeItem(DROPPED_RUN_KEY);
const serverRestarted = ref(false);
let lastInitSeat: number | null = null;
let lastGameState: TableHostMessageOf<'game_state'> | null = null;
const stepDeadlineOpen = ref(false);
const reofferAt = ref<number | null>(null);

function wsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}${DEV_HOST_WS_PATH}`;
}

function wsSend(message: Record<string, unknown>): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

function connect(): void {
  ws = new WebSocket(wsUrl());
  ws.addEventListener('open', () =>
    wsSend({ type: 'hello', clientId, loadId, ...(joinedRunId === null ? {} : { runId: joinedRunId }) }),
  );
  ws.addEventListener('message', (ev) => {
    let msg: HostOutbound;
    try {
      msg = JSON.parse(ev.data as string);
    } catch {
      return;
    }
    onHostMessage(msg);
  });
  ws.addEventListener('close', ({ code }) => {
    if (closedByUs) return;
    if (cfg.startLobby && code === LOBBY_DUPLICATE_TAB) {
      clientId = loadLobbyClientId(TABLE_CLIENT_KEY, 'c', true);
      connect();
      return;
    }
    if (joinedRunId !== null) sessionStorage.setItem(DROPPED_RUN_KEY, joinedRunId);
    connected.value = false;
    reconnectTimer = setTimeout(connect, 1000);
  });
}

function reloadPage(): void {
  location.reload();
}

function startFromLobby(): void {
  errorMsg.value = null;
  wsSend({ type: 'start' });
}

function onHostMessage(msg: HostOutbound): void {
  connected.value = true;
  switch (msg.type) {
    case 'welcome':
      joinedRunId = msg.runId;
      sessionStorage.removeItem(DROPPED_RUN_KEY);
      break;
    case 'stale_run':
      serverRestarted.value = true;
      break;
    case 'start_lobby':
      startLobby.value = msg;
      break;
    case 'lobby': {
      startLobby.value = null;
      seats.value = msg.seats as SeatInfo[];
      setDebugAvailable(msg.debug === true);
      onAppliedOptions(msg.gameOptions);
      onSeatOptions(msg.seats as SeatInfo[]);
      const mine = (msg.seats as SeatInfo[]).find((s) => s.mine);
      // Don't clear an already-known seat from a lobby broadcast (init is authoritative).
      if (mine) mySeat.value = mine.seat;
      break;
    }
    case 'joined':
      mySeat.value = msg.seat;
      errorMsg.value = null;
      break;
    case 'error':
      errorMsg.value = msg.message;
      break;
    case 'init':
      errorMsg.value = null;
      // The cached view belongs to the old seat; a replay must never pair it with the new one (#1151).
      if (msg.seat !== lastInitSeat) lastGameState = null;
      lastInitSeat = msg.seat;
      mySeat.value = msg.seat;
      postToGame({ source: TABLE_HOST_SOURCE, type: 'init', seat: msg.seat, teachingDisabled: cfg.teachingDisabled === true });
      break;
    case 'game_state': {
      const view = 'patch' in msg ? applyViewPatch(lastGameState?.view, msg.patch) : msg.view;
      if (view === undefined && 'patch' in msg) {
        wsSend({ type: 'getState' });
        break;
      }
      const fields: Omit<TableHostMessageOf<'game_state'>, 'view' | 'patch'> = {
        source: TABLE_HOST_SOURCE,
        type: 'game_state',
        winners: msg.winners,
        // isDraw must be relayed, or every real draw renders as Game Over.
        isDraw: msg.isDraw,
        // Stamped as the frame comes off the socket and replays forward the same stamp; a stamp at re-post would add the frame's age back on.
        deadlineAt: msg.deadlineAt,
        watchEndsAt: msg.watchEndsAt,
        serverNow: msg.serverNow,
        receivedAt: Date.now(),
      };
      lastGameState = { ...fields, view: view as SeatView };
      stepDeadlineOpen.value = msg.deadlineAt !== null;
      reofferAt.value = msg.reofferAt;
      postToGame('patch' in msg ? { ...fields, patch: msg.patch } : lastGameState);
      // Shown only once the frame carrying it is on its way to the game, so a page that reads the seed reads the game dealt from it.
      dealtFrom.value = msg.seed;
      if (pendingRestart.value) {
        pendingRestart.value = false;
        toast.info('Game restarted');
      }
      break;
    }
    case 'server_response':
      postToGame({ source: TABLE_HOST_SOURCE, type: 'server_response', requestId: msg.requestId, result: msg.result });
      break;
    case 'follow':
      followActive.value = msg.enabled;
      break;
    case 'debugToggle':
      toggleDebug();
      break;
    case 'uiSwitch':
      selectedUi.value = msg.name;
      onUiSelect();
      break;
    case 'rules_reload':
      rulesReloading.value = msg.state === 'reloading';
      if (msg.state === 'failed') errorMsg.value = msg.message;
      break;
  }
}

const iframeRef = ref<HTMLIFrameElement | null>(null);

function postToGame(message: TableHostMessage | DevHostMessage): void {
  const win = iframeRef.value?.contentWindow;
  if (!win) return;
  // JSON round-trip delivers plain data as prod does; structured clone would throw on live elements.
  const payload = JSON.parse(JSON.stringify(message));
  win.postMessage(payload, '*');
}

// Production hosts send a heartbeat; without one the connection dot sticks on connecting. 3s stays under the game's 10s stale timeout.
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

const sendSafeArea = useFrameSafeArea(iframeRef, postToGame);

function onIframeLoad(): void {
  postToGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' });
  if (heartbeatTimer === null) {
    heartbeatTimer = setInterval(() => postToGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' }), 3000);
  }
  if (lastInitSeat != null) postToGame({ source: TABLE_HOST_SOURCE, type: 'init', seat: lastInitSeat, teachingDisabled: cfg.teachingDisabled === true });
  if (lastGameState) postToGame(lastGameState);
  postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-debug-available', available: debugAvailable.value });
  postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-ui-list-request' });
  if (selectedUi.value) postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-ui-select', name: selectedUi.value });
}

function onWindowMessage(event: MessageEvent): void {
  // Another site can frame or open this page; only our own game frame may drive it (#719).
  const frame = iframeRef.value?.contentWindow;
  if (!frame || event.source !== frame) return;
  if (!event.data || event.data.source !== TABLE_PAGE_SOURCE) return;
  const data = event.data as TablePageMessage | DevPageMessage;
  // The shell is listening now, which a load does not promise.
  if (data.type === 'game_ready') {
    sendSafeArea();
    return;
  }
  // debug:restart is a host-chrome op; caught before the server_request forward, which would send it to the host to be dropped.
  if (data.type === 'server_request' && data.op === 'debug:restart') {
    restartGame();
    return;
  }
  if (data.type === 'server_request' && data.op === 'debug:switch-seat') {
    switchSeat(Number(data.payload?.seat));
    return;
  }
  if (data.type === 'server_request') {
    wsSend({
      type: 'server_request',
      requestId: data.requestId,
      op: data.op,
      payload: data.payload ?? {},
    });
    return;
  }
  if (data.type === 'request-state') {
    if (lastInitSeat != null) postToGame({ source: TABLE_HOST_SOURCE, type: 'init', seat: lastInitSeat, teachingDisabled: cfg.teachingDisabled === true });
    if (lastGameState) postToGame(lastGameState);
    postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-debug-available', available: debugAvailable.value });
    return;
  }
  if (data.type === 'dev-debug-state') {
    debugOpen.value = !!data.open;
    return;
  }
  if (data.type === 'dev-ui-list' && Array.isArray(data.uis)) {
    uiOptions.value = data.uis;
    if (!uiOptions.value.includes(selectedUi.value)) {
      selectedUi.value = uiOptions.value[0] ?? '';
      postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-ui-select', name: selectedUi.value });
    }
  }
}

function takeSeat(seat: number): void {
  errorMsg.value = null;
  wsSend({ type: 'join', seat, name: nameInput.value.trim() || undefined, color: colorInput.value });
}
function leaveSeat(): void {
  wsSend({ type: 'leave' });
  mySeat.value = null;
}
function fireDeadline(): void {
  wsSend({ type: 'fireDeadline' });
}
function skipWait(): void {
  wsSend({ type: 'skipWait' });
}
function toggleFollow(): void {
  wsSend({ type: 'follow', enabled: !followActive.value });
}
function onUiSelect(): void {
  postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-ui-select', name: selectedUi.value });
}

function seatLabel(seat: SeatInfo): string {
  if (!seat.held) return `Seat ${seat.seat}`;
  return seat.name + (seat.connected ? '' : ' (away)');
}

const seatSwitcherOpen = ref(false);
const seatSwitcherRef = ref<HTMLElement | null>(null);
const seatSwitcherTrigger = ref<HTMLElement | null>(null);

const overflowOpen = ref(false);
const overflowRef = ref<HTMLElement | null>(null);
const overflowTrigger = ref<HTMLElement | null>(null);

const tableSetupOpen = ref(false);
const dealSeedField = ref<HTMLElement | null>(null);

const debugOpen = ref(false);
const debugAvailable = ref(false);
function setDebugAvailable(available: boolean): void {
  if (available === debugAvailable.value) return;
  debugAvailable.value = available;
  if (!available) debugOpen.value = false;
  postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-debug-available', available });
}
function toggleDebug(): void {
  if (!debugAvailable.value) return;
  postToGame({ source: TABLE_HOST_SOURCE, type: 'dev-debug-toggle' });
}

const seatChosen = useMenuDismiss(seatSwitcherOpen, seatSwitcherRef, seatSwitcherTrigger);
const overflowChosen = useMenuDismiss(overflowOpen, overflowRef, overflowTrigger);
function toggleTableSetupFromMenu(): void {
  tableSetupOpen.value = !tableSetupOpen.value;
  overflowChosen(tableSetupOpen.value ? dealSeedField : undefined);
}
// New game armed in the menu disarms when the menu closes, however it closes, so reopening it never restarts on one click (#667).
watch(overflowOpen, (open) => {
  if (!open) cancelRestartConfirm();
});
function handleChromeKeydown(e: KeyboardEvent) {
  if (tableSetupOpen.value) handleEscape(e, () => { tableSetupOpen.value = false; });
}

function optionValueLabel(opt: DevOptionDef, value: unknown): string {
  if (value === undefined || value === null) return '—';
  return opt.choices?.find((c) => c.value === value)?.label ?? getDisplayFromValue(value);
}

function switchSeat(target: number): void {
  if (target === mySeat.value) return;
  const targetInfo = seats.value.find((s) => s.seat === target);
  if (targetInfo && !canTake(targetInfo)) return;

  if (followActive.value) {
    wsSend({ type: 'follow', enabled: false });
  }

  leaveSeat();
  takeSeat(target);
}

onMounted(() => {
  applyTheme();
  window.addEventListener('message', onWindowMessage);
  document.addEventListener('keydown', handleChromeKeydown);
  connect();

  // Gated by import.meta.env.DEV so Vite strips the global from production builds.
  if (import.meta.env.DEV) {
    const snapshot = () => readDevtoolsSnapshot(iframeRef.value?.contentWindow);
    window.__BOARDSMITH_DEVTOOLS = {
      getState: (_seat?: number) => snapshot()?.state ?? null,
      getAvailableActions: (_seat?: number) => snapshot()?.availableActions ?? [],
      getActionMetadata: (_seat?: number) => snapshot()?.actionMetadata,
      getBoardInteractionState: () => snapshot()?.boardInteraction ?? null,
      getFlowDebugInfo: (_seat?: number) => snapshot()?.flowDebugInfo ?? null,
      getPendingAction: (_seat?: number) => snapshot()?.pendingAction ?? null,
    };
  }
});

onUnmounted(() => {
  window.removeEventListener('message', onWindowMessage);
  document.removeEventListener('keydown', handleChromeKeydown);
  closedByUs = true;
  if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (restartConfirmTimer !== null) clearTimeout(restartConfirmTimer);
  ws?.close();
});
</script>

<template>
  <div class="dev-host">
    <Toast />

    <div class="dev-grain" aria-hidden="true"></div>
    <div class="dev-vignette" aria-hidden="true"></div>

    <div v-if="serverRestarted" class="dev-host__center" role="status" data-testid="server-restarted">
      <p>The dev server restarted. Reload to join the new game.</p>
      <button type="button" class="btn" @click="reloadPage">Reload</button>
    </div>

    <div v-else-if="!connected || (cfg.startLobby && !startLobby && seats.length === 0)" class="dev-host__center">
      <p>Connecting to the dev host…</p>
    </div>

    <div v-else-if="startLobby" class="dev-host__center">
      <StartLobby :game="cfg.displayName" :roster="startLobby" :error="errorMsg" @start="startFromLobby" />
    </div>

    <div v-else-if="mySeat === null" class="dev-host__center">
      <div class="lobby">
        <header class="lobby__head">
          <strong>{{ cfg.displayName }}</strong>
          <span class="dev-chrome__badge">join · pick a seat</span>
        </header>

        <p class="lobby__hint">
          This game is in progress — pick an open seat to join. Open seats are played by bot
          until someone takes them.
        </p>

        <div class="lobby__seats">
          <div
            v-for="seat in seats"
            :key="seat.seat"
            class="seat-card"
            :class="{ 'seat-card--mine': seat.seat === mySeat, 'seat-card--open': canTake(seat) }"
          >
            <span class="seat-card__num">Seat {{ seat.seat }}</span>
            <span
              v-if="seat.color"
              class="seat-card__swatch"
              :style="{ background: seat.color }"
            ></span>
            <span class="seat-card__name">{{ seatLabel(seat) }}</span>
            <span
              v-if="seat.held"
              class="seat-card__dot"
              :class="seat.connected ? 'is-online' : 'is-offline'"
            ></span>
            <button
              v-if="canTake(seat)"
              type="button"
              class="btn"
              :aria-label="`Take seat ${seat.seat}`"
              @click="takeSeat(seat.seat)"
            >
              Take seat
            </button>
          </div>
        </div>

        <div class="lobby__claim">
          <label>
            Name
            <input v-model="nameInput" type="text" placeholder="optional" />
          </label>
          <div v-if="cfg.colorPalette.length" class="lobby__colors">
            <span class="dev-chrome__label">Color</span>
            <button
              v-for="c in cfg.colorPalette"
              :key="c.value"
              type="button"
              class="color-swatch"
              :class="{
                'color-swatch--on': colorInput === c.value,
                'color-swatch--taken': takenColors.has(c.value) && colorInput !== c.value,
              }"
              :style="{ background: c.value }"
              :title="c.label"
              :aria-label="c.label"
              :aria-pressed="colorInput === c.value"
              :disabled="takenColors.has(c.value) && colorInput !== c.value && !colorsShared"
              @click="colorInput = c.value"
            ></button>
            <span class="lobby__hint">Applies from the next game</span>
          </div>
          <template v-if="cfg.gameOptions.length || cfg.presets.length">
            <label
              v-if="cfg.presets.length"
              class="lobby__option"
            >
              <span class="dev-chrome__label">Preset</span>
              <select
                v-model="presetSelection"
                class="dev-chrome__select"
                data-testid="lobby-preset-picker"
                @change="onPresetSelect"
              >
                <option value="">Custom</option>
                <option v-for="p in cfg.presets" :key="p.name" :value="p.name">{{ p.name }}</option>
              </select>
            </label>
            <label
              v-for="opt in cfg.gameOptions"
              :key="opt.id"
              class="lobby__option"
            >
              <span class="dev-chrome__label">{{ opt.label || opt.id }}</span>
              <span
                v-if="opt.designerOnly"
                class="dev-chrome__badge"
                data-testid="designer-only"
                title="No player sees this option: only boardsmith simulate and this table set it"
              >Designer only</span>
              <GameOptionField v-model="optionSelection[opt.id]" :opt="opt" :testid="`lobby-option-${opt.id}`" />
            </label>
            <button type="button" class="btn" data-testid="lobby-apply-options" @click="applyLobbyOptions">
              Apply
            </button>
          </template>
        </div>

        <div v-if="rulesReloading" class="dev-chrome__reloading" role="status" data-testid="rules-reloading">
          Reloading rules…
        </div>
        <div v-if="errorMsg" class="dev-chrome__error">{{ errorMsg }}</div>
      </div>
    </div>

    <template v-else>
      <header class="dev-chrome">
        <div class="dev-chrome__bar">
          <span class="dev-chrome__brand">Dev</span>
          <div class="dev-chrome__toggle">
            <div class="dev-chrome__seat-switcher" ref="seatSwitcherRef">
              <button
                type="button"
                class="dev-chrome__badge dev-chrome__badge--btn"
                ref="seatSwitcherTrigger"
                data-testid="seat-switcher"
                :data-following="String(followActive)"
                aria-haspopup="true"
                aria-controls="dev-seat-menu"
                :aria-expanded="seatSwitcherOpen"
                @click="seatSwitcherOpen = !seatSwitcherOpen"
              >
                {{ followActive ? 'Following' : `Seat ${mySeat}` }} ▾
              </button>
              <div v-if="seatSwitcherOpen" id="dev-seat-menu" class="seat-switcher-menu">
                <button
                  type="button"
                  class="seat-switcher-menu__item"
                  data-testid="follow-active-seat"
                  :class="{ 'seat-switcher-menu__item--current': followActive }"
                  @click="seatChosen(); toggleFollow()"
                >
                  <span class="dev-chrome__btn-icon" aria-hidden="true">{{ followActive ? '◉' : '○' }}</span>
                  Follow active seat
                </button>
                <div class="seat-switcher-menu__sep"></div>
                <button
                  v-for="seat in seats"
                  :key="seat.seat"
                  type="button"
                  class="seat-switcher-menu__item"
                  :class="{
                    'seat-switcher-menu__item--current': seat.seat === mySeat,
                    'seat-switcher-menu__item--disabled': !canTake(seat) && seat.seat !== mySeat,
                  }"
                  :disabled="!canTake(seat) && seat.seat !== mySeat"
                  @click="seatChosen(); switchSeat(seat.seat)"
                >
                  <span class="seat-switcher-menu__dot"
                    :class="seat.connected ? 'is-online' : 'is-offline'"
                  ></span>
                  {{ seat.name || `Seat ${seat.seat}` }}
                  <span v-if="seat.bot" class="seat-switcher-menu__ai">bot</span>
                  <span v-if="seat.seat === mySeat" class="seat-switcher-menu__current-label"> (you)</span>
                </button>
                <div class="seat-switcher-menu__sep"></div>
                <!-- The host auto-seats the first browser, so without this a solo dev could never reach the lobby picker. -->
                <button
                  type="button"
                  class="seat-switcher-menu__item"
                  data-testid="leave-seat"
                  @click="seatSwitcherOpen = false; leaveSeat()"
                >
                  <span class="dev-chrome__btn-icon" aria-hidden="true">←</span>
                  Back to lobby
                </button>
              </div>
            </div>
          </div>

          <div class="dev-chrome__bar-actions">
            <label
              v-if="uiOptions.length > 1"
              class="dev-chrome__ui-switch"
              title="Dev only — switch which UI renders this game. Production builds ship the chosen UI only."
            >
              <span class="dev-chrome__label dev-chrome__label--icon-only" aria-hidden="true">UI</span>
              <select v-model="selectedUi" class="dev-chrome__select" @change="onUiSelect">
                <option v-for="name in uiOptions" :key="name" :value="name">{{ name }}</option>
              </select>
            </label>
            <div class="dev-chrome__overflow" ref="overflowRef">
              <button
                type="button"
                ref="overflowTrigger"
                class="dev-chrome__overflow-trigger btn"
                aria-label="More dev controls"
                aria-haspopup="true"
                aria-controls="dev-overflow-menu"
                :aria-expanded="overflowOpen"
                @click="overflowOpen = !overflowOpen"
              >…</button>
              <div v-if="overflowOpen" id="dev-overflow-menu" class="dev-chrome__overflow-menu">
                <button
                  type="button"
                  class="btn btn--start"
                  data-testid="new-game"
                  :class="{ 'btn--confirming': restartConfirming }"
                  @click="restartConfirming && overflowChosen(); handleNewGameClick()"
                >
                  <span class="dev-chrome__btn-icon" aria-hidden="true">↺</span>
                  <span class="dev-chrome__btn-label">{{ restartConfirming ? 'Confirm restart?' : 'New game' }}</span>
                </button>
                <button
                  v-if="stepDeadlineOpen"
                  type="button"
                  class="btn"
                  data-testid="fire-deadline"
                  title="Close the timed step now, as if its time ran out"
                  @click="overflowChosen(); fireDeadline()"
                >
                  <span class="dev-chrome__btn-icon" aria-hidden="true">⏱</span>
                  <span class="dev-chrome__btn-label">End step</span>
                </button>
                <button
                  v-if="reofferAt !== null"
                  type="button"
                  class="btn"
                  data-testid="skip-wait"
                  :data-reoffer-at="reofferAt"
                  title="Move the step's clock on to when a greyed action opens"
                  @click="overflowChosen(); skipWait()"
                >
                  <span class="dev-chrome__btn-icon" aria-hidden="true">»</span>
                  <span class="dev-chrome__btn-label">Skip wait</span>
                </button>
                <button
                  type="button"
                  class="btn"
                  data-testid="table-setup-toggle"
                  :class="{ 'btn--on': tableSetupOpen }"
                  :aria-expanded="tableSetupOpen"
                  @click="toggleTableSetupFromMenu"
                >
                  <span class="dev-chrome__btn-icon" aria-hidden="true">⚙</span>
                  <span class="dev-chrome__btn-label">Table setup</span>
                </button>
                <button
                  v-if="debugAvailable"
                  type="button"
                  class="btn"
                  data-testid="debug-toggle"
                  :class="{ 'btn--on': debugOpen }"
                  :aria-pressed="debugOpen"
                  @click="overflowChosen(); toggleDebug()"
                >
                  <span class="dev-chrome__btn-icon" aria-hidden="true">⟨⟩</span>
                  <span class="dev-chrome__btn-label">Debug</span>
                </button>
              </div>
            </div>
            <div class="dev-chrome__bar-wide">
              <button
                type="button"
                class="btn btn--start"
                data-testid="new-game"
                :class="{ 'btn--confirming': restartConfirming }"
                @click="handleNewGameClick"
              >{{ restartConfirming ? 'Confirm restart?' : 'New game' }}</button>
              <button
                v-if="stepDeadlineOpen"
                type="button"
                class="btn"
                data-testid="fire-deadline"
                title="Close the timed step now, as if its time ran out"
                @click="fireDeadline"
              >
                End step
              </button>
              <button
                v-if="reofferAt !== null"
                type="button"
                class="btn"
                data-testid="skip-wait"
                :data-reoffer-at="reofferAt"
                title="Move the step's clock on to when a greyed action opens"
                @click="skipWait"
              >
                Skip wait
              </button>
              <button
                type="button"
                class="btn"
                data-testid="table-setup-toggle"
                :class="{ 'btn--on': tableSetupOpen }"
                :aria-expanded="tableSetupOpen"
                @click="tableSetupOpen = !tableSetupOpen"
              >
                Table setup
              </button>
              <button
                v-if="debugAvailable"
                type="button"
                class="btn"
                data-testid="debug-toggle"
                :class="{ 'btn--on': debugOpen }"
                :aria-pressed="debugOpen"
                @click="toggleDebug"
              >
                Debug
              </button>
            </div>
          </div>
        </div>
        <div v-if="tableSetupOpen" class="table-setup">
          <dl class="table-setup__dl">
            <div class="table-setup__row">
              <dt>Players</dt>
              <dd data-testid="table-players">{{ seats.length }}</dd>
            </div>
            <div class="table-setup__row">
              <dt>bot seats</dt>
              <dd>{{ cfg.botSeats.length ? cfg.botSeats.join(', ') : 'none' }}</dd>
            </div>
            <div class="table-setup__row">
              <dt>bot level</dt>
              <dd>{{ cfg.botLevel || '—' }}</dd>
            </div>
            <div class="table-setup__row">
              <dt>Seed</dt>
              <dd data-testid="game-seed">{{ dealtFrom ?? '' }}</dd>
            </div>
            <template v-if="cfg.gameOptions.length">
              <div class="table-setup__group-header">Game options</div>
              <div
                v-for="opt in cfg.gameOptions"
                :key="opt.id"
                class="table-setup__row"
              >
                <dt>
                  {{ opt.label || opt.id }}
                  <span
                    v-if="opt.designerOnly"
                    class="dev-chrome__badge"
                    data-testid="designer-only"
                    title="No player sees this option: only boardsmith simulate and this table set it"
                  >Designer only</span>
                </dt>
                <dd>{{ optionValueLabel(opt, appliedOptions[opt.id]) }}</dd>
              </div>
            </template>
          </dl>
          <form
            v-if="seatOptionDefs.length"
            class="table-setup__seat-options"
            data-testid="seat-options-form"
            @submit.prevent="applySeatOptions"
          >
            <div class="table-setup__group-header">Player options</div>
            <fieldset
              v-for="(values, index) in seatOptionEdits"
              :key="index"
              class="table-setup__seat"
            >
              <legend>Seat {{ index + 1 }}<template v-if="seats[index]?.held"> · {{ seats[index].name }}</template></legend>
              <label v-for="opt in seatOptionDefs" :key="opt.id" class="table-setup__seat-option">
                <span>{{ opt.label || opt.id }}</span>
                <select
                  v-if="opt.type === 'select'"
                  v-model="values[opt.id]"
                  class="dev-chrome__select"
                  :data-testid="`seat-option-${index + 1}-${opt.id}`"
                >
                  <option v-for="c in opt.choices" :key="c.value" :value="c.value">
                    {{ c.label }}
                  </option>
                </select>
                <input
                  v-else-if="opt.type === 'number'"
                  v-model.number="values[opt.id]"
                  type="number"
                  :min="opt.min"
                  :max="opt.max"
                  :step="opt.step"
                  :data-testid="`seat-option-${index + 1}-${opt.id}`"
                />
                <input
                  v-else-if="opt.type === 'boolean'"
                  v-model="values[opt.id]"
                  type="checkbox"
                  :data-testid="`seat-option-${index + 1}-${opt.id}`"
                />
                <input
                  v-else-if="opt.type === 'exclusive'"
                  type="radio"
                  :name="`seat-option-${opt.id}`"
                  :checked="values[opt.id] !== undefined"
                  :data-testid="`seat-option-${index + 1}-${opt.id}`"
                  @change="giveExclusive(opt, index + 1)"
                />
              </label>
            </fieldset>
            <button type="submit" class="btn" data-testid="apply-player-options">Apply and deal</button>
          </form>
          <form class="table-setup__deal" data-testid="deal-form" @submit.prevent="dealFromSeed">
            <label>
              Deal from seed
              <input ref="dealSeedField" v-model="dealSeedInput" type="text" data-testid="deal-seed" />
            </label>
            <label>
              Players
              <input
                v-model.number="dealPlayersInput"
                type="number"
                :min="cfg.minPlayers"
                :max="cfg.maxPlayers"
                step="1"
                data-testid="deal-players"
              />
            </label>
            <label v-for="opt in cfg.gameOptions" :key="opt.id">
              {{ opt.label || opt.id }}
              <GameOptionField v-model="dealOptionsInput[opt.id]" :opt="opt" :testid="`deal-option-${opt.id}`" />
            </label>
            <button type="submit" class="btn" data-testid="deal">Deal</button>
          </form>
        </div>

        <div v-if="rulesReloading" class="dev-chrome__reloading" role="status" data-testid="rules-reloading">
          Reloading rules…
        </div>
        <div v-if="errorMsg" class="dev-chrome__error">{{ errorMsg }}</div>
      </header>

      <main class="dev-host__stage">
        <iframe
          ref="iframeRef"
          class="dev-host__frame"
          :src="cfg.gameUrl"
          title="BoardSmith game"
          @load="onIframeLoad"
        ></iframe>
      </main>
    </template>
  </div>
</template>

<style scoped>
.dev-host {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  background: var(--bsg-bg);
  color: var(--bsg-ink);
  font-family: system-ui, -apple-system, sans-serif;
}

/* No background-attachment: fixed; it causes compositing jank on mobile. */

.dev-grain {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  opacity: 0.07;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url(%23n)'/%3E%3C/svg%3E");
  background-repeat: repeat;
  background-size: 200px 200px;
}

.dev-vignette {
  position: fixed;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background-image: radial-gradient(
    ellipse at center,
    transparent 35%,
    color-mix(in srgb, var(--bsg-bg) 70%, transparent) 100%
  );
}

.dev-host__center {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  position: relative;
  z-index: 2;
}

.lobby {
  width: 100%;
  max-width: 520px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: 12px;
}

.lobby__head {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 1.15rem;
}

.lobby__hint {
  font-size: 0.85rem;
  color: var(--bsg-ink-3);
  line-height: 1.4;
}

.lobby__seats {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.seat-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--bsg-line-2);
  background: var(--bsg-bg);
}

.seat-card--mine {
  border-color: var(--bsg-accent-2);
}

.seat-card__num {
  font-size: 0.8rem;
  color: var(--bsg-ink-3);
  min-width: 54px;
}

.seat-card__swatch {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  border: 1px solid var(--bsg-line-2);
}

.seat-card__name {
  flex: 1 1 auto;
  font-size: 0.9rem;
}

.seat-card--open .seat-card__name {
  color: var(--bsg-ink-3);
  font-style: italic;
}

.seat-card__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.seat-card__dot.is-online {
  background: var(--bsg-ok);
}

.seat-card__dot.is-offline {
  background: var(--bsg-away);
}

.lobby__claim {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.lobby__colors {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.lobby__option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.color-swatch {
  min-width: 24px;
  min-height: 24px;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: 2px solid transparent;
  cursor: pointer;
}

.color-swatch--on {
  border-color: var(--bsg-ink);
}

.color-swatch--taken {
  opacity: 0.4;
}

.color-swatch:disabled {
  cursor: not-allowed;
}

.btn {
  padding: 6px 14px;
  border-radius: 6px;
  border: 1px solid var(--bsg-line-2);
  background: var(--bsg-bg);
  color: var(--bsg-ink);
  cursor: pointer;
}

.dev-chrome__bar .btn {
  padding: 3px 10px;
  font-size: 0.78rem;
  line-height: 1.3;
}

.btn--start {
  border: 1px solid var(--bsg-line-2);
  background: transparent;
  color: var(--bsg-ink-2);
}

.btn--start:hover {
  background: var(--bsg-field);
  border-color: var(--bsg-line-2);
}

.btn--start:disabled {
  opacity: 0.5;
  cursor: default;
}

.btn--start.btn--confirming {
  border-color: color-mix(in srgb, var(--bsg-danger) 60%, transparent);
  color: var(--bsg-danger);
}

.btn--start.btn--confirming:hover {
  background: color-mix(in srgb, var(--bsg-danger) 10%, transparent);
}

.btn--on {
  border-color: var(--bsg-accent);
  background: color-mix(in srgb, var(--bsg-accent) 15%, transparent);
  color: var(--bsg-accent-2);
}

:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bsg-bg), 0 0 0 4px var(--bsg-accent);
  border-radius: var(--bsg-r-sm, 4px);
}

.dev-chrome {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  background: var(--bsg-surface);
  border-bottom: 1px solid var(--bsg-line);
  position: relative;
  /* Above .dev-host__stage so the chrome's dropdowns paint over the game iframe instead of being clipped. */
  z-index: 30;
}

.dev-chrome__brand {
  flex: none;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--bsg-ink-3);
}

.dev-chrome__overflow {
  position: relative;
  display: none;
}

.dev-chrome__overflow-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  z-index: 10;
  min-width: 200px;
  box-shadow: 0 4px 12px color-mix(in srgb, var(--bsg-bg) 60%, transparent);
}

.dev-chrome__bar-wide {
  display: flex;
  align-items: center;
  gap: 10px;
}

.dev-chrome__bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: nowrap;
  padding: 4px 12px;
  min-height: 34px;
}

.dev-chrome__toggle {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.dev-chrome__bar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
}

.dev-chrome__badge {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 2px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--bsg-accent) 15%, transparent);
  color: var(--bsg-accent-2);
}

.dev-chrome__label {
  font-size: 0.8rem;
  color: var(--bsg-ink-3);
}

.dev-chrome__ui-switch {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dev-chrome__select {
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  border: 1px solid var(--bsg-line-2);
  border-radius: 6px;
  padding: 2px 6px;
  font-size: 0.78rem;
  cursor: pointer;
}

.dev-chrome__select:hover {
  border-color: var(--bsg-accent);
}

.dev-chrome input {
  background: var(--bsg-field);
  color: var(--bsg-ink);
  border: 1px solid var(--bsg-line-2);
  border-radius: 4px;
  padding: 4px 8px;
}

.lobby__claim input {
  background: var(--bsg-field);
  color: var(--bsg-ink);
  border: 1px solid var(--bsg-line-2);
  border-radius: 4px;
  padding: 4px 8px;
  margin-left: 6px;
}

.dev-chrome__reloading {
  color: var(--bsg-accent);
  font-size: 0.85rem;
}

.dev-chrome__error {
  color: var(--bsg-danger);
  font-size: 0.85rem;
}

.dev-host__stage {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  z-index: 2;
}

.dev-host__frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}

.dev-chrome__seat-switcher {
  position: relative;
}

.dev-chrome__badge--btn {
  background: color-mix(in srgb, var(--bsg-accent) 15%, transparent);
  color: var(--bsg-accent-2);
  border: 1px solid color-mix(in srgb, var(--bsg-accent) 30%, transparent);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  cursor: pointer;
}

.dev-chrome__badge--btn:hover {
  background: color-mix(in srgb, var(--bsg-accent) 25%, transparent);
}

.seat-switcher-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 20;
  min-width: 160px;
  box-shadow: 0 4px 12px color-mix(in srgb, var(--bsg-bg) 50%, transparent);
}

.seat-switcher-menu__item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--bsg-ink);
  cursor: pointer;
  font-size: 0.85rem;
  text-align: left;
  width: 100%;
}

.seat-switcher-menu__item:hover:not(:disabled) {
  background: color-mix(in srgb, var(--bsg-accent) 10%, transparent);
}

.seat-switcher-menu__item--current {
  color: var(--bsg-accent-2);
}

.seat-switcher-menu__item--disabled,
.seat-switcher-menu__item:disabled {
  opacity: 0.45;
  cursor: default;
}

.seat-switcher-menu__sep {
  height: 1px;
  background: var(--bsg-line);
  margin: 4px 2px;
}

.seat-switcher-menu__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.seat-switcher-menu__dot.is-online {
  background: var(--bsg-ok);
}

.seat-switcher-menu__dot.is-offline {
  background: var(--bsg-away);
}

.seat-switcher-menu__ai {
  font-size: 0.65rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--bsg-ink-3);
  background: var(--bsg-field);
  padding: 1px 4px;
  border-radius: 3px;
}

.seat-switcher-menu__current-label {
  color: var(--bsg-ink-3);
  font-size: 0.8em;
}

.table-setup {
  padding: 10px 16px 12px;
  border-top: 1px solid var(--bsg-line);
  background: var(--bsg-surface);
}

.table-setup__dl {
  display: grid;
  grid-template-columns: auto;
  gap: 0;
  margin: 0;
  padding: 0;
}

.table-setup__group-header {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--bsg-ink-3);
  padding: 8px 0 4px;
  grid-column: 1 / -1;
  border-top: 1px solid var(--bsg-line-2);
  margin-top: 6px;
}

.table-setup__group-header:first-child {
  border-top: none;
  margin-top: 0;
}

.table-setup__row {
  display: flex;
  gap: 12px;
  align-items: baseline;
  padding: 3px 0;
}

.table-setup__row dt {
  font-size: 0.8rem;
  color: var(--bsg-ink-3);
  min-width: 100px;
  flex-shrink: 0;
}

.table-setup__row dd {
  font-size: 0.85rem;
  color: var(--bsg-ink);
  margin: 0;
  font-variant-numeric: tabular-nums;
}

.table-setup__deal {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding-top: 8px;
  margin-top: 6px;
  border-top: 1px solid var(--bsg-line-2);
  font-size: 0.8rem;
  color: var(--bsg-ink-3);
}

.table-setup__seat-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: flex-end;
  margin-top: 6px;
  border-top: 1px solid var(--bsg-line-2);
}

.table-setup__seat-options .table-setup__group-header {
  flex-basis: 100%;
}

.table-setup__seat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 160px;
  margin: 0;
  padding: 4px 10px 8px;
  border: 1px solid var(--bsg-line-2);
  border-radius: 6px;
}

.table-setup__seat legend {
  padding: 0 4px;
  font-size: 0.8rem;
  color: var(--bsg-ink);
}

.table-setup__seat-option {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  font-size: 0.8rem;
  color: var(--bsg-ink-3);
}

.table-setup__deal input[type='number'],
.table-setup__seat-option input[type='number'] {
  width: 5em;
}

.table-setup__deal input,
.table-setup__seat-option input[type='number'] {
  font: inherit;
  color: var(--bsg-ink);
  background: var(--bsg-bg);
  border: 1px solid var(--bsg-line);
  border-radius: 4px;
  padding: 3px 6px;
}

.table-setup__deal input {
  margin-left: 8px;
}

/* A finger's target, as the shell's controls have; a checkbox or radio keeps its glyph size and its label is the target. */
@media (pointer: coarse) {
  .dev-host button,
  .dev-host select,
  .dev-host input:not([type='checkbox'], [type='radio']) {
    min-width: 44px;
    min-height: 44px;
  }

  /* WebKit's menu list theme resets a select's min-height, but keeps its height. */
  .dev-host select {
    height: 44px;
  }

  .lobby__option,
  .table-setup__seat-option,
  .table-setup__deal label {
    min-height: 44px;
  }

  .table-setup__deal label {
    display: inline-flex;
    align-items: center;
  }
}

@media (width < 640px) {
  .dev-chrome__bar-wide {
    display: none;
  }

  .dev-chrome__overflow {
    display: block;
  }

  .dev-chrome__btn-label {
  }

  .dev-chrome__label--icon-only {
  }

  .dev-chrome__bar-actions {
    gap: 8px;
  }
}
</style>
