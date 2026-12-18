import { defineComponent, h, onMounted, onUnmounted, ref, vModelSelect, withDirectives } from 'vue';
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
import type { RealtimeDevNewGame, RealtimeDevNotice } from './realtime-dev-matches.js';
import './lobby.css';

type DevState = Extract<RealtimeDevNotice, { type: 'dev-state' }>;

export default defineComponent((props: { game: string; lobby: boolean }) => {
  const clientKey = 'boardsmith:realtime-dev-client-id';
  let client = loadLobbyClientId(clientKey, 'rt');
  const roster = ref<CheckInLobby | null>(null);
  const dev = ref<DevState | null>(null);
  // '' is Normal start.
  const picked = ref('');
  const refused = ref<string | null>(null);
  const frame = ref<HTMLIFrameElement | null>(null);
  const gameUrl = `/index.html?${REALTIME_HOST_PARAM}`;
  let checkIn: WebSocket | null = null;
  let bar: WebSocket | null = null;
  let started = false;
  const retries = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;

  function relayUrl(phase: 'check-in' | 'play' | 'dev'): string {
    const url = new URL(REALTIME_RELAY_PATH, location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set(phase, client);
    return url.href;
  }

  function retry(connect: () => void): void {
    const timer = setTimeout(() => {
      retries.delete(timer);
      connect();
    }, 1000);
    retries.add(timer);
  }

  function connectCheckIn(): void {
    checkIn = new WebSocket(relayUrl('check-in'));
    checkIn.addEventListener('message', ({ data }) => {
      const message: CheckInLobby | { type: 'lobby_started' } = JSON.parse(data);
      if (message.type === 'lobby_started') started = true;
      else roster.value = message;
    });
    checkIn.addEventListener('close', ({ code }) => {
      if (disposed || started) return;
      if (code === LOBBY_DUPLICATE_TAB) {
        client = loadLobbyClientId(clientKey, 'rt', true);
        connectCheckIn();
        return;
      }
      roster.value = null;
      retry(connectCheckIn);
    });
  }

  function connectBar(): void {
    bar = new WebSocket(relayUrl('dev'));
    bar.addEventListener('message', ({ data }) => {
      const notice: RealtimeDevNotice = JSON.parse(data);
      if (notice.type === 'dev-refused') {
        refused.value = notice.reason;
        return;
      }
      // Another browser's New game moves every picker to the scenario it started.
      if (notice.match !== dev.value?.match) {
        picked.value = notice.scenario ?? '';
        refused.value = null;
      }
      dev.value = notice;
    });
    bar.addEventListener('close', () => {
      if (!disposed) retry(connectBar);
    });
  }

  function start(): void {
    if (checkIn?.readyState === WebSocket.OPEN) checkIn.send(JSON.stringify({ type: 'start' }));
  }

  function newGame(): void {
    const request: RealtimeDevNewGame = { type: 'new-game', scenario: picked.value || null };
    if (bar?.readyState === WebSocket.OPEN) bar.send(JSON.stringify(request));
    else refused.value = 'The dev host is not connected. Wait for it to reconnect, then pick New game again.';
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
    connectBar();
    if (props.lobby) connectCheckIn();
  });
  onUnmounted(() => {
    disposed = true;
    for (const timer of retries) clearTimeout(timer);
    checkIn?.close();
    bar?.close();
    window.removeEventListener('message', offerRelay);
  });

  function scenarioPicker(scenarios: readonly string[]) {
    const select = withDirectives(
      h('select', { 'data-testid': 'realtime-scenario-picker', 'onUpdate:modelValue': (name: string) => (picked.value = name) }, [
        h('option', { value: '' }, 'Normal start'),
        ...scenarios.map((name) => h('option', { key: name, value: name }, name)),
      ]),
      [[vModelSelect, picked.value]],
    );
    return h('label', { class: 'bs-realtime-dev-bar__field' }, [h('span', { class: 'bs-realtime-dev-bar__label' }, 'Start from'), select]);
  }

  // What the bar shows of the match in play: its seats, the scenario it started from and the controls that start the next.
  function matchBar({ seats, scenarios, scenario }: DevState) {
    const picking = scenarios.length > 0;
    return [
      h('span', { class: 'bs-realtime-dev-bar__info' }, `${seats} seat${seats === 1 ? '' : 's'}`),
      picking ? h('span', { class: 'bs-realtime-dev-bar__info', 'data-testid': 'realtime-applied-scenario' }, `Started from ${scenario ?? 'Normal start'}`) : null,
      h('div', { class: 'bs-realtime-dev-bar__actions' }, [
        picking ? scenarioPicker(scenarios) : null,
        h('button', { type: 'button', class: 'bs-realtime-dev-bar__button', 'data-testid': 'realtime-new-game', onClick: newGame }, 'New game'),
      ]),
    ];
  }

  function devBar(state: DevState | null) {
    return h('header', { class: 'bs-realtime-dev-bar' }, [
      h('span', { class: 'bs-realtime-dev-bar__brand' }, 'Dev'),
      h('span', { class: 'bs-realtime-dev-bar__game' }, props.game),
      ...(state?.match == null ? [] : matchBar(state)),
      refused.value === null ? null : h('p', { role: 'alert', class: 'bs-realtime-dev-bar__error' }, refused.value),
    ]);
  }

  function stage(state: DevState | null) {
    if (state?.match != null) {
      // Keyed by match, so New game loads a fresh page that joins the new match.
      return h('iframe', {
        key: state.match,
        ref: frame,
        class: 'bs-realtime-game-frame',
        src: gameUrl,
        title: 'BoardSmith game',
        onLoad: () => frame.value?.focus(),
      });
    }
    return h('div', { class: 'bs-realtime-lobby' }, [
      props.lobby && roster.value
        ? h(LobbyScreen, { game: props.game, screen: { stage: 'check-in', view: roster.value, start }, error: null })
        : h('p', { role: 'status' }, 'Connecting to the dev host…'),
    ]);
  }

  return () => h('div', { class: 'bs-realtime-dev-host' }, [devBar(dev.value), stage(dev.value)]);
}, { props: ['game', 'lobby'] });
