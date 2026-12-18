<script setup lang="ts">
/// <reference types="vite/client" />
import { ref, computed, onMounted, onUnmounted, shallowRef } from 'vue';
import { useFrameSafeArea } from './use-frame-safe-area.js';
import type { WorldDevConfig } from './world-config-types.js';
import { WORLD_HOST_SOURCE, WORLD_UI_SOURCE } from '../../ui/world/worldProtocol.js';
import { loadDevClientId, WORLD_CLIENT_KEY } from './dev-client-id.js';
import { applyTheme } from '../../ui/theme.js';
import { useMenuDismiss } from './use-menu-dismiss.js';

const props = defineProps<{ config: WorldDevConfig }>();
const cfg = props.config;

const clientId = loadDevClientId(WORLD_CLIENT_KEY, 'w');
// The frame numbers its requests from 0 on each load, so this load id lets the host answer only the load that asked (#1099).
const loadId = `l-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;

interface PendingEvent {
  id: string;
  due: number;
  command: string;
  owner: string;
  everyMs?: number;
}
interface WorldStatus {
  seatCount: number;
  seats: Array<{ player: string; seat: number }>;
  presence: number[];
  resident: string[];
  dirty: string[];
  pending: PendingEvent[];
  nextDue: number | null;
  worldNow: number;
  clockSkewMs: number;
  storePath: string;
  completed: boolean;
}

const connected = ref(false);
const mySeat = ref<number | null>(null);
const status = ref<WorldStatus | null>(null);
const notices = ref<string[]>([]);
const rulesReloading = ref(false);
const worldName = ref(cfg.displayName);

const lastState = shallowRef<Record<string, unknown> | null>(null);

// Offers come in their own frame, often before the iframe listens, and a quiet world never resends them, so they are held for replay (#245).
interface RetainedOffers {
  revision: number;
  // Undefined means no state frame has named the seat yet; null would read as a seat switch and retire a current set (#250).
  seat: number | null | undefined;
  frame: Record<string, unknown>;
}
const lastOffers = shallowRef<RetainedOffers | null>(null);

function note(message: string): void {
  notices.value = [...notices.value.slice(-4), message];
}

const WS_PATH = '/__boardsmith/world';
let ws: WebSocket | null = null;

function wsSend(message: Record<string, unknown>): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

function connect(): void {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}${WS_PATH}`);
  ws.addEventListener('open', () => {
    connected.value = true;
    wsSend({ type: 'hello', clientId, loadId });
  });
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data as string) as Record<string, unknown>;
    onHostMessage(message);
  });
  ws.addEventListener('close', () => {
    connected.value = false;
    if (lastState.value !== null) {
      postToWorld({ ...lastState.value, phase: 'lost', notice: 'The dev host stopped answering.' });
    }
  });
}

// Every host message the frame awaits by requestId must be listed here, or its panel waits for a timeout (#227).
const RELAYED_TO_FRAME = new Set([
  'world_events',
  'world_response',
  'world_pick_result',
  'world_quote_result',
]);

// A seat switch re-pushes the same revision, so the held offers are retired on a seat change as well as a new revision (#245).
function takeState(message: Record<string, unknown>): void {
  const seat = (message.seat as number | null) ?? null;
  const held = lastOffers.value;
  if (held !== null) {
    if (held.revision !== (message.revision as number)) {
      lastOffers.value = null;
    } else if (held.seat === undefined) {
      // A set that overtook its own state frame is current, so it is bound to this seat, not retired (#250).
      lastOffers.value = { ...held, seat };
    } else if (held.seat !== seat) {
      lastOffers.value = null;
    }
  }
  mySeat.value = seat;
  worldName.value = (message.worldName as string | null) ?? cfg.displayName;
  lastState.value = message;
  postToWorld(message);
}

function takeOffers(message: Record<string, unknown>): void {
  const revision = message.revision as number;
  const state = lastState.value;
  const current = state === null || revision === (state.revision as number);
  lastOffers.value = current
    ? { revision, seat: state === null ? undefined : ((state.seat as number | null) ?? null), frame: message }
    : null;
  postToWorld(message);
}

function onHostMessage(message: Record<string, unknown>): void {
  if (RELAYED_TO_FRAME.has(message.type as string)) {
    postToWorld(message);
    return;
  }
  switch (message.type) {
    case 'world_state':
      takeState(message);
      return;
    case 'world_offers':
      takeOffers(message);
      return;
    case 'world_status':
      status.value = message as unknown as WorldStatus;
      return;
    case 'world_reload':
      // This socket's host is gone after a rules rebuild and Vite has already reloaded the UI, so the page starts over.
      note('The world reloaded on its new rules.');
      location.reload();
      return;
    case 'world_notice':
      note(message.message as string);
      return;
    case 'world_rules_reload':
      rulesReloading.value = message.state === 'reloading';
      if (message.state === 'failed') note(message.message as string);
      return;
  }
}

const frameRef = ref<HTMLIFrameElement | null>(null);

function postToWorld(message: Record<string, unknown>): void {
  const win = frameRef.value?.contentWindow;
  if (!win) return;
  win.postMessage({ ...message, source: WORLD_HOST_SOURCE }, '*');
}

function replayHeld(): void {
  if (lastState.value === null) return;
  postToWorld(lastState.value);
  if (lastOffers.value !== null) postToWorld(lastOffers.value.frame);
}

const sendSafeArea = useFrameSafeArea(frameRef, postToWorld);

function onFrameLoad(): void {
  replayHeld();
}

type WorldFrameMessage = { source?: string; type?: string; [key: string]: unknown };

function fromWorldFrame(event: MessageEvent): WorldFrameMessage | null {
  // Another site can frame or open this page; only our own world frame may drive it (#719).
  const frame = frameRef.value?.contentWindow;
  if (!frame || event.source !== frame) return null;
  const data = event.data as WorldFrameMessage | undefined;
  return data?.source === WORLD_UI_SOURCE ? data : null;
}

function onWindowMessage(event: MessageEvent): void {
  const data = fromWorldFrame(event);
  if (data === null) return;
  if (data.type === 'world_ready') {
    sendSafeArea();
    replayHeld();
    return;
  }
  if (data.type === 'world_command') {
    wsSend({
      type: 'action',
      requestId: data.requestId as string,
      order: data.order,
      action: data.action as string,
      args: (data.args as Record<string, unknown>) ?? {},
    });
    return;
  }
  if (data.type === 'world_pick') {
    wsSend({
      type: 'pick',
      requestId: data.requestId as string,
      action: data.action as string,
      selection: data.selection as string,
      args: data.args,
    });
  }
  if (data.type === 'world_quote') {
    wsSend({
      type: 'quote',
      requestId: data.requestId as string,
      action: data.action as string,
      args: data.args,
    });
  }
}

const seats = computed(() => Array.from({ length: cfg.seatCount }, (_, i) => i + 1));
const seatMenuOpen = ref(false);
const seatMenuRef = ref<HTMLElement | null>(null);
const seatMenuTrigger = ref<HTMLElement | null>(null);
const seatChosen = useMenuDismiss(seatMenuOpen, seatMenuRef, seatMenuTrigger);

function takeSeat(seat: number): void {
  seatChosen();
  if (seat === mySeat.value) return;
  wsSend({ type: 'attach', seat });
}

function fireDue(): void {
  wsSend({ type: 'fire_due' });
}

function wake(): void {
  wsSend({ type: 'wake' });
}

const nextDueIn = computed(() => {
  const s = status.value;
  if (!s || s.nextDue === null) return null;
  return Math.max(0, s.nextDue - s.worldNow);
});

function humanMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 3_600_000)}h`;
}

onMounted(() => {
  // The world frame installs the --bsg-* tokens only in its own document, so this outer bar installs them too.
  applyTheme();
  window.addEventListener('message', onWindowMessage);
  connect();
});
onUnmounted(() => {
  window.removeEventListener('message', onWindowMessage);
  ws?.close();
});
</script>

<template>
  <div class="world-dev">
    <header class="world-dev__bar">
      <span class="world-dev__brand">World</span>
      <span class="world-dev__name">{{ worldName }}</span>

      <span class="world-dev__dot" :class="{ 'world-dev__dot--on': connected }" />

      <div ref="seatMenuRef" class="world-dev__seat">
        <!-- data-seat lets a smoke walk playing several seats take the one its spec names (#471). -->
        <button
          ref="seatMenuTrigger"
          type="button"
          data-testid="world-seat-switcher"
          aria-controls="world-seat-menu"
          :data-seat="mySeat ?? undefined"
          @click="seatMenuOpen = !seatMenuOpen"
        >
          Seat {{ mySeat ?? '—' }} ▾
        </button>
        <ul v-if="seatMenuOpen" id="world-seat-menu" class="world-dev__menu">
          <li v-for="seat in seats" :key="seat">
            <button
              type="button"
              data-testid="world-take-seat"
              :data-seat="seat"
              :aria-current="seat === mySeat"
              @click="takeSeat(seat)"
            >
              Seat {{ seat }}
              <em v-if="status?.presence.includes(seat)">here</em>
            </button>
          </li>
        </ul>
      </div>

      <span class="world-dev__field" title="Seats with an open connection to this world">
        Present: {{ status?.presence.join(', ') || 'nobody' }}
      </span>

      <span class="world-dev__field">
        Queue: {{ status?.pending.length ?? 0 }}
        <template v-if="nextDueIn !== null">(next in {{ humanMs(nextDueIn) }})</template>
      </span>
      <button type="button" :disabled="!status?.pending.length" @click="fireDue">
        Fire due events now
      </button>
      <span v-if="status && status.clockSkewMs > 0" class="world-dev__field world-dev__skew">
        clock +{{ humanMs(status.clockSkewMs) }}
      </span>

      <button type="button" title="Drop everything resident and rehydrate from the store" @click="wake">
        Wake from parked
      </button>
      <span class="world-dev__field">Resident: {{ status?.resident.length ?? 0 }}</span>
    </header>

    <p v-if="rulesReloading" class="world-dev__notice" role="status" data-testid="rules-reloading">
      Reloading rules…
    </p>
    <p v-for="(line, i) in notices" :key="i" class="world-dev__notice" role="status">{{ line }}</p>

    <iframe
      ref="frameRef"
      class="world-dev__frame"
      :src="cfg.worldUrl"
      title="World surface"
      @load="onFrameLoad"
    />

    <footer class="world-dev__foot">
      <span>{{ cfg.storePath }}</span>
      <span v-if="status?.dirty.length">· {{ status.dirty.length }} not yet durable</span>
      <span v-if="status?.completed">· this world reports it is complete</span>
    </footer>
  </div>
</template>

<style scoped>
.world-dev {
  display: flex;
  flex-direction: column;
  height: 100%;
  font: 13px/1.4 system-ui, -apple-system, sans-serif;
  background: var(--bsg-bg);
  color: var(--bsg-ink);
}
.world-dev__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  padding: 0.4rem 0.75rem;
  background: var(--bsg-surface);
  border-bottom: 1px solid var(--bsg-line);
}
.world-dev__brand {
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  font-size: 11px;
  color: var(--bsg-ink-2);
}
.world-dev__name { font-weight: 600; }
.world-dev__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--bsg-danger);
}
.world-dev__dot--on { background: var(--bsg-ok); }
.world-dev__field { color: var(--bsg-ink-2); }
.world-dev__skew { color: var(--bsg-warn); }
.world-dev__generic { color: var(--bsg-warn); }
.world-dev button {
  font: inherit;
  color: inherit;
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line-2);
  border-radius: 4px;
  padding: 0.2rem 0.55rem;
  cursor: pointer;
}
.world-dev button:disabled { opacity: 0.45; cursor: default; }
.world-dev__seat { position: relative; }
.world-dev__menu {
  position: absolute;
  z-index: 5;
  top: 100%;
  left: 0;
  margin-top: 0.25rem;
  list-style: none;
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line-2);
  border-radius: 4px;
  max-height: 16rem;
  overflow-y: auto;
  min-width: 9rem;
}
.world-dev__menu button {
  width: 100%;
  text-align: left;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.world-dev__menu button[aria-current='true'] { background: color-mix(in srgb, var(--bsg-accent) 30%, transparent); }
.world-dev__menu em { color: var(--bsg-ink); font-style: normal; float: right; }
.world-dev__notice {
  margin: 0;
  padding: 0.4rem 0.75rem;
  background: color-mix(in srgb, var(--bsg-warn) 15%, transparent);
  color: var(--bsg-ink);
  border-bottom: 1px solid color-mix(in srgb, var(--bsg-warn) 40%, transparent);
}
.world-dev__frame {
  flex: 1 1 auto;
  width: 100%;
  border: 0;
  background: var(--bsg-bg);
}
.world-dev__foot {
  display: flex;
  gap: 0.5rem;
  padding: 0.3rem 0.75rem;
  font-size: 11px;
  color: var(--bsg-ink-3);
  background: var(--bsg-surface);
  border-top: 1px solid var(--bsg-line);
}
</style>
