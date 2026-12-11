// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import DevHost from './DevHost.vue';
import type { DevHostConfig } from './config-types.js';
import { useToast } from '../../ui/composables/useToast.js';

interface MockWS {
  readyState: number;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  simulateOpen(): void;
  simulateMessage(data: Record<string, unknown>): void;
}

let mockWsInstance: MockWS | null = null;

class FakeWebSocket {
  readyState: number = WebSocket.CONNECTING;
  send = vi.fn();
  close = vi.fn();
  private listeners: Record<string, Array<(ev: unknown) => void>> = {};

  constructor(_url: string) {
    mockWsInstance = this as unknown as MockWS;
    (this as unknown as MockWS).simulateOpen = () => this._simulateOpen();
    (this as unknown as MockWS).simulateMessage = (data) => this._simulateMessage(data);
  }

  addEventListener(event: string, cb: (ev: unknown) => void) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(cb);
  }

  removeEventListener(event: string, cb: (ev: unknown) => void) {
    if (this.listeners[event]) {
      this.listeners[event] = this.listeners[event].filter((l) => l !== cb);
    }
  }

  private _simulateOpen() {
    this.readyState = WebSocket.OPEN;
    this.listeners['open']?.forEach((cb) => cb({}));
  }

  private _simulateMessage(data: Record<string, unknown>) {
    const ev = { data: JSON.stringify(data) };
    this.listeners['message']?.forEach((cb) => cb(ev));
  }
}

const TEST_CONFIG: DevHostConfig = {
  displayName: 'Test Game',
  minPlayers: 2,
  maxPlayers: 2,
  playerCount: 2,
  botSeats: [],
  botLevel: '',
  gameOptions: [],
  playerOptions: [],
  presets: [],
  colorPalette: [],
  gameUrl: 'http://localhost:3000/game',
};

const SEAT_LOBBY = {
  type: 'lobby',
  scenarios: [],
  scenario: null,
  seats: [
    { seat: 1, held: true, mine: false, name: 'Alice', connected: true },
    { seat: 2, held: false, mine: false, name: '', connected: false },
  ],
};

async function mountAndActivate(config: DevHostConfig = TEST_CONFIG): Promise<VueWrapper> {
  const wrapper = mount(DevHost, {
    props: { config },
    attachTo: document.body,
  });
  await wrapper.vm.$nextTick();
  const ws = mockWsInstance!;
  ws.simulateOpen();
  await wrapper.vm.$nextTick();
  ws.simulateMessage(SEAT_LOBBY);
  await wrapper.vm.$nextTick();
  ws.simulateMessage({ type: 'init', seat: 1 });
  await wrapper.vm.$nextTick();
  return wrapper;
}

function findNewGameBtn(wrapper: VueWrapper): ReturnType<VueWrapper['find']> {
  const buttons = wrapper.findAll('.btn--start');
  return buttons[0];
}

beforeEach(() => {
  mockWsInstance = null;
  vi.stubGlobal('WebSocket', FakeWebSocket);
  // jsdom has no layout observer; the dev host watches its frame's box (#1611).
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', reload: vi.fn() });
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('DevHost — two-click restart confirm', () => {
  it('first click sets confirm state but does NOT send restart WS frame', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    const btn = findNewGameBtn(wrapper);
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toContain('New game');

    await btn.trigger('click');
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames.find((f) => f.type === 'restart')).toBeUndefined();

    expect(findNewGameBtn(wrapper).text()).toContain('Confirm restart');
  });

  it('second click within confirm window sends restart and resets to normal label', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    await findNewGameBtn(wrapper).trigger('click');
    await wrapper.vm.$nextTick();

    await findNewGameBtn(wrapper).trigger('click');
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames.find((f) => f.type === 'restart')).toBeDefined();

    expect(findNewGameBtn(wrapper).text()).toContain('New game');
  });

  it('confirm window auto-cancels after 5 s without sending restart', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    await findNewGameBtn(wrapper).trigger('click');
    await wrapper.vm.$nextTick();
    expect(findNewGameBtn(wrapper).text()).toContain('Confirm restart');

    vi.advanceTimersByTime(6000);
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames.find((f) => f.type === 'restart')).toBeUndefined();

    expect(findNewGameBtn(wrapper).text()).toContain('New game');
  });
});

describe('DevHost — broadcast toast on restart', () => {
  it('receiving game_state after restart shows an info toast and clears pendingRestart', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;

    await findNewGameBtn(wrapper).trigger('click');
    await wrapper.vm.$nextTick();
    await findNewGameBtn(wrapper).trigger('click');
    await wrapper.vm.$nextTick();

    const { toasts } = useToast();
    const countBefore = toasts.value.length;

    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [] });
    await wrapper.vm.$nextTick();

    expect(toasts.value.length).toBe(countBefore + 1);
    const added = toasts.value[toasts.value.length - 1];
    expect(added.type).toBe('info');
    expect(added.message.toLowerCase()).toContain('restart');
  });

  it('game_state without a prior restart does NOT show a toast', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;

    const { toasts } = useToast();
    const countBefore = toasts.value.length;

    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [] });
    await wrapper.vm.$nextTick();

    expect(toasts.value.length).toBe(countBefore);
  });
});

describe('DevHost: dealing from a seed (#460)', () => {
  async function openTableSetup(wrapper: VueWrapper): Promise<void> {
    await wrapper.findAll('[data-testid="table-setup-toggle"]')[0].trigger('click');
    await wrapper.vm.$nextTick();
  }

  it('Table setup shows the seed of the game on screen, once its state has arrived', async () => {
    const wrapper = await mountAndActivate();
    await openTableSetup(wrapper);
    expect(wrapper.find('[data-testid="game-seed"]').text()).toBe('');

    mockWsInstance!.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], seed: 'opening' });
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-testid="game-seed"]').text()).toBe('opening');
  });

  it('deals a new game from the seed typed there, and shows no seed until that game arrives', async () => {
    const wrapper = await mountAndActivate();
    await openTableSetup(wrapper);
    const ws = mockWsInstance!;
    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], seed: 'opening' });
    ws.send.mockClear();

    await wrapper.find('[data-testid="deal-seed"]').setValue('scoring-deal');
    await wrapper.find('[data-testid="deal-form"]').trigger('submit');

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames).toEqual([{ type: 'restart', seed: 'scoring-deal', playerCount: 2 }]);
    expect(wrapper.find('[data-testid="game-seed"]').text()).toBe('');
    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], seed: 'scoring-deal' });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="game-seed"]').text()).toBe('scoring-deal');
  });

  it('#1602: deals at the player count typed there, which starts at the seats the table has and keeps to the game\'s range', async () => {
    const wrapper = await mountAndActivate({ ...TEST_CONFIG, maxPlayers: 4 });
    await openTableSetup(wrapper);
    const ws = mockWsInstance!;
    const players = wrapper.find('[data-testid="deal-players"]');
    expect((players.element as HTMLInputElement).value).toBe('2');
    expect(players.attributes()).toMatchObject({ type: 'number', min: '2', max: '4' });
    ws.send.mockClear();

    await wrapper.find('[data-testid="deal-seed"]').setValue('crowded');
    await players.setValue('3');
    await wrapper.find('[data-testid="deal-form"]').trigger('submit');

    expect(ws.send.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([{ type: 'restart', seed: 'crowded', playerCount: 3 }]);
    ws.simulateMessage({ ...SEAT_LOBBY, seats: [...SEAT_LOBBY.seats, { seat: 3, held: false, mine: false, name: '', connected: false }] });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="table-players"]').text()).toBe('3');
  });

  it('#1684: deals with the game options set there, which start at the applied ones, and clears an error about an earlier deal', async () => {
    const wrapper = await mountAndActivate({
      ...TEST_CONFIG,
      gameOptions: [
        { id: 'tower', type: 'select', label: 'Tower', default: 'none', choices: [{ value: 'none', label: 'None' }, { value: 'tar', label: 'Tar Works' }] },
        { id: 'lit', type: 'boolean', label: 'Lit', default: false },
      ],
    });
    await openTableSetup(wrapper);
    const ws = mockWsInstance!;
    ws.simulateMessage({ ...SEAT_LOBBY, gameOptions: { tower: 'tar', lit: false } });
    ws.simulateMessage({ type: 'error', message: 'Game option "rounds" must be between 1 and 10, got 11.' });
    await wrapper.vm.$nextTick();
    const tower = wrapper.find('[data-testid="deal-option-tower"]');
    expect((tower.element as HTMLSelectElement).selectedIndex).toBe(1);
    expect(tower.findAll('option').map((option) => option.attributes('data-value'))).toEqual(['none', 'tar']);
    ws.send.mockClear();

    await wrapper.find('[data-testid="deal-seed"]').setValue('tarry');
    await wrapper.find('[data-testid="deal-option-lit"]').setValue(true);
    await wrapper.find('[data-testid="deal-form"]').trigger('submit');

    expect(ws.send.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([
      { type: 'restart', seed: 'tarry', playerCount: 2, gameOptions: { tower: 'tar', lit: true } },
    ]);
    expect(wrapper.find('.dev-chrome__error').exists()).toBe(false);
  });
});

describe('DevHost — an error about the previous game', () => {
  it('is cleared when the page is seated into a new game', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;

    ws.simulateMessage({ type: 'error', message: 'This game cannot continue on your edited rules: x.' });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.dev-chrome__error').exists()).toBe(true);

    ws.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.dev-chrome__error').exists()).toBe(false);
  });
});

describe('DevHost — debug:restart postMessage routing (D11 RED #1)', () => {
  it('a server_request postMessage with op:"debug:restart" results in {type:"restart"} being sent on the wire', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    window.dispatchEvent(
      new MessageEvent('message', {
        source: (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow,
        data: {
          source: 'shufflewick-game',
          type: 'server_request',
          requestId: 'req-0',
          op: 'debug:restart',
          payload: {},
        },
      }),
    );
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames.find((f) => f.type === 'restart')).toBeDefined();
  });

  it('does NOT forward debug:restart to the host as a generic unhandled server_request', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    window.dispatchEvent(
      new MessageEvent('message', {
        source: (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow,
        data: {
          source: 'shufflewick-game',
          type: 'server_request',
          requestId: 'req-1',
          op: 'debug:restart',
          payload: {},
        },
      }),
    );
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    const forwarded = frames.find(
      (f) => f.type === 'server_request' && f.op === 'debug:restart',
    );
    expect(forwarded).toBeUndefined();
  });
});

describe('DevHost — messages from a window other than the game frame (#719)', () => {
  it('ignores a debug:restart that the game frame did not send', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    window.dispatchEvent(
      new MessageEvent('message', {
        source: { postMessage() {} } as unknown as MessageEventSource,
        data: { source: 'shufflewick-game', type: 'server_request', requestId: 'req-x', op: 'debug:restart', payload: {} },
      }),
    );
    await wrapper.vm.$nextTick();

    expect(ws.send).not.toHaveBeenCalled();
  });
});

describe('DevHost — while a saved rules edit is building (#379)', () => {
  it('says "Reloading rules…" until the host runs the new rules', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    expect(wrapper.find('[data-testid="rules-reloading"]').exists()).toBe(false);

    ws.simulateMessage({ type: 'rules_reload', state: 'reloading' });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="rules-reloading"]').text()).toBe('Reloading rules…');

    ws.simulateMessage({ type: 'rules_reload', state: 'reloaded' });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="rules-reloading"]').exists()).toBe(false);
  });

  it('says why when the edit did not load', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.simulateMessage({ type: 'rules_reload', state: 'reloading' });
    const message = 'Your edited rules did not load, so this table is still running the ones it had: Expected ";"';
    ws.simulateMessage({ type: 'rules_reload', state: 'failed', message });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="rules-reloading"]').exists()).toBe(false);
    expect(wrapper.find('.dev-chrome__error').text()).toBe(message);
  });
});
