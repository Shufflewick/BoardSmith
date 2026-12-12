import { defineComponent, h, onMounted, onUnmounted, ref } from 'vue';
import {
  parsePageBridgeMessage,
  REALTIME_BRIDGE_SOURCE,
  REALTIME_HOST_PARAM,
  REALTIME_RELAY_PATH,
  type RelayAddressAnswer,
} from '../../realtime/protocol.js';
import { loadLobbyClientId, LOBBY_DUPLICATE_TAB } from './dev-client-id.js';
import LobbyScreen from './LobbyScreen.js';
import type { CheckInLobby } from './lobby.js';

export default defineComponent((props: { game: string }) => {
  const clientKey = 'boardsmith:realtime-dev-client-id';
  let client = loadLobbyClientId(clientKey, 'rt');
  const roster = ref<CheckInLobby | null>(null);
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
      const message: CheckInLobby | { type: 'lobby_started' } = JSON.parse(data);
      if (message.type === 'lobby_started') started.value = true;
      else roster.value = message;
    });
    socket.addEventListener('close', ({ code }) => {
      if (disposed || started.value) return;
      if (code === LOBBY_DUPLICATE_TAB) {
        client = loadLobbyClientId(clientKey, 'rt', true);
        connect();
        return;
      }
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
    const request = parsePageBridgeMessage(event.data);
    // The page shows its own result, so the dev host has nothing to do when its game ends.
    if (request?.type !== 'relay-request') return;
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

  return () => {
    if (started.value) {
      return h('iframe', {
        ref: frame,
        class: 'bs-realtime-game-frame',
        src: gameUrl,
        title: 'BoardSmith game',
        onLoad: () => frame.value?.focus(),
      });
    }
    return h('div', { class: 'bs-realtime-lobby' }, [
      roster.value
        ? h(LobbyScreen, { game: props.game, screen: { stage: 'check-in', view: roster.value, start }, error: null })
        : h('p', { role: 'status' }, 'Connecting to the dev host…'),
    ]);
  };
}, { props: ['game'] });
