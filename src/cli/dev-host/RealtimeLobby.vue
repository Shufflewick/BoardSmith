<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import {
  parseRelayAddressRequest,
  REALTIME_BRIDGE_SOURCE,
  REALTIME_HOST_PARAM,
  REALTIME_RELAY_PATH,
  type RelayAddressAnswer,
} from '../../realtime/protocol.js';
import { loadDevClientId } from './dev-client-id.js';
import StartLobby from './StartLobby.vue';
import type { RealtimeLobbyMessage, StartLobbyView } from './start-lobby.js';

defineProps<{ game: string }>();
const client = loadDevClientId('boardsmith:realtime-dev-client-id', 'rt', sessionStorage);
const roster = ref<StartLobbyView | null>(null);
const started = ref(false);
const frame = ref<HTMLIFrameElement | null>(null);
const gameUrl = `/index.html?${REALTIME_HOST_PARAM}`;
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

function relayUrl(phase: 'check-in' | 'play'): string {
  const url = new URL(REALTIME_RELAY_PATH, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set(phase, client);
  return url.href;
}

function connect(): void {
  socket = new WebSocket(relayUrl('check-in'));
  socket.addEventListener('message', ({ data }) => {
    const message: RealtimeLobbyMessage = JSON.parse(data);
    if (message.type === 'lobby_started') started.value = true;
    else roster.value = message;
  });
  socket.addEventListener('close', () => {
    if (disposed || started.value) return;
    roster.value = null;
    retry = setTimeout(connect, 1000);
  });
}

function start(): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'start' }));
}

function offerRelay(event: MessageEvent): void {
  const page = frame.value?.contentWindow;
  if (!page || event.source !== page || event.origin !== location.origin) return;
  const request = parseRelayAddressRequest(event.data);
  if (request === null) return;
  const answer: RelayAddressAnswer = {
    source: REALTIME_BRIDGE_SOURCE,
    type: 'relay-address',
    requestId: request.requestId,
    url: relayUrl('play'),
  };
  page.postMessage(answer, location.origin);
}

onMounted(() => {
  window.addEventListener('message', offerRelay);
  connect();
});
onUnmounted(() => {
  disposed = true;
  clearTimeout(retry);
  socket?.close();
  window.removeEventListener('message', offerRelay);
});
</script>

<template>
  <iframe v-if="started" ref="frame" :src="gameUrl" title="BoardSmith game" @load="frame?.focus()"></iframe>
  <div v-else class="lobby-page">
    <StartLobby v-if="roster" :game="game" :roster="roster" @start="start" />
    <p v-else role="status">Connecting to the dev host…</p>
  </div>
</template>

<style scoped>
iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}

.lobby-page {
  display: grid;
  min-height: 100%;
  padding: 24px;
  place-items: safe center;
  color: var(--bsg-ink);
  background: var(--bsg-bg);
  font-family: system-ui, sans-serif;
}
</style>
