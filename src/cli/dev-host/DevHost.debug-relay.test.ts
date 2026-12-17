// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import DevHost from './DevHost.vue';
import type { DevHostConfig } from './config-types.js';
import { diffView, stampRev } from '../../session/view-patch.js';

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
  debug: true,
  seats: [
    { seat: 1, held: true, mine: false, name: 'Alice', connected: true },
    { seat: 2, held: false, mine: false, name: '', connected: false },
  ],
};

async function mountAndActivate(): Promise<VueWrapper> {
  const wrapper = mount(DevHost, {
    props: { config: TEST_CONFIG },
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

function spyOnIframePostMessage(wrapper: VueWrapper): ReturnType<typeof vi.fn> {
  const iframe = wrapper.find('iframe').element as HTMLIFrameElement;
  const spy = vi.fn();
  Object.defineProperty(iframe, 'contentWindow', {
    value: { postMessage: spy },
    configurable: true,
  });
  return spy;
}

beforeEach(() => {
  mockWsInstance = null;
  vi.stubGlobal('WebSocket', FakeWebSocket);
  // jsdom has no layout observer; the dev host watches its frame's box (#1611).
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', reload: vi.fn() });
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('DevHost — debugToggle relay', () => {
  it('a debugToggle host message produces exactly one dev-debug-toggle postMessage', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);

    ws.simulateMessage({ type: 'debugToggle' });
    await wrapper.vm.$nextTick();

    const debugToggleCalls = postSpy.mock.calls.filter(
      (c) => (c[0] as { type?: string }).type === 'dev-debug-toggle',
    );
    expect(debugToggleCalls).toHaveLength(1);
  });
});

describe('DevHost — uiSwitch relay', () => {
  it('a uiSwitch host message with name="custom" produces a dev-ui-select postMessage with that name', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);

    ws.simulateMessage({ type: 'uiSwitch', name: 'custom' });
    await wrapper.vm.$nextTick();

    const uiSelectCalls = postSpy.mock.calls.filter(
      (c) => (c[0] as { type?: string }).type === 'dev-ui-select',
    );
    expect(uiSelectCalls.length).toBeGreaterThanOrEqual(1);
    expect(uiSelectCalls[uiSelectCalls.length - 1][0]).toMatchObject({ name: 'custom' });
  });
});

describe('DevHost — game_state isDraw relay (D10)', () => {
  it('relays isDraw:true from the host game_state through to the iframe', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);

    ws.simulateMessage({
      type: 'game_state',
      view: { some: 'state' },
      isComplete: true,
      winners: [],
      isDraw: true,
    });
    await wrapper.vm.$nextTick();

    const gameStateCalls = postSpy.mock.calls.filter(
      (c) => (c[0] as { type?: string }).type === 'game_state',
    );
    expect(gameStateCalls.length).toBeGreaterThanOrEqual(1);
    expect(gameStateCalls[gameStateCalls.length - 1][0]).toMatchObject({ isDraw: true });
  });

  it('relays isDraw:false for a normal (non-draw) completion', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);

    ws.simulateMessage({
      type: 'game_state',
      view: { some: 'state' },
      isComplete: true,
      winners: [1],
      isDraw: false,
    });
    await wrapper.vm.$nextTick();

    const gameStateCalls = postSpy.mock.calls.filter(
      (c) => (c[0] as { type?: string }).type === 'game_state',
    );
    expect(gameStateCalls[gameStateCalls.length - 1][0]).toMatchObject({ isDraw: false });
  });
});

describe('DevHost — game_state deadline relay (#302)', () => {
  afterEach(() => vi.restoreAllMocks());
  const lastGameState = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.type === 'game_state').at(-1);

  it('relays deadlineAt and serverNow, and stamps receivedAt when the frame comes off the socket', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);
    vi.spyOn(Date, 'now').mockReturnValue(5_000);

    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], isDraw: false, deadlineAt: 9_000, serverNow: 4_000 });
    await wrapper.vm.$nextTick();

    expect(lastGameState(postSpy)).toMatchObject({ deadlineAt: 9_000, serverNow: 4_000, receivedAt: 5_000 });
  });

  it('forwards the original receivedAt when the frame is replayed on request-state', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);
    const now = vi.spyOn(Date, 'now').mockReturnValue(5_000);
    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], isDraw: false, deadlineAt: 9_000, serverNow: 4_000 });
    await wrapper.vm.$nextTick();

    now.mockReturnValue(7_000);
    window.dispatchEvent(new MessageEvent('message', { source: (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow, data: { source: 'shufflewick-game', type: 'request-state' } }));
    await wrapper.vm.$nextTick();

    expect(lastGameState(postSpy)).toMatchObject({ deadlineAt: 9_000, serverNow: 4_000, receivedAt: 5_000 });
  });

  it('offers "End step" only while a deadline is open, and it asks the host to fire it', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const endStep = () => wrapper.findAll('[data-testid="fire-deadline"]');

    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], isDraw: false, deadlineAt: null, serverNow: 4_000 });
    await wrapper.vm.$nextTick();
    expect(endStep()).toHaveLength(0);

    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], isDraw: false, deadlineAt: 9_000, serverNow: 4_000 });
    await wrapper.vm.$nextTick();
    expect(endStep().length).toBeGreaterThan(0);

    ws.send.mockClear();
    await endStep()[0].trigger('click');
    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames).toEqual([{ type: 'fireDeadline' }]);
  });
});

describe('DevHost — game_state patch relay (#1616)', () => {
  const lastFrame = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.map((c) => c[0] as { type?: string; view?: unknown; patch?: unknown }).filter((m) => m.type === 'game_state').at(-1)!;
  const lastView = (spy: ReturnType<typeof vi.fn>) => lastFrame(spy).view;
  const v1 = stampRev({ flowState: {}, state: { messages: [{ text: 'a' }] } });
  const v2 = stampRev({ flowState: {}, state: { messages: [{ text: 'a' }, { text: 'b' }] } });
  const v3 = stampRev({ flowState: {}, state: { messages: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] } });
  const full = (view: unknown) => ({ type: 'game_state', view, isComplete: false, winners: [] });
  const patch = (from: { rev: string }, to: unknown) => ({ type: 'game_state', patch: { base: from.rev, ops: diffView(from, to) }, isComplete: false, winners: [] });

  it('relays a patch to the game, and replays the whole view it applied it to', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);
    ws.simulateMessage(full(v1));
    ws.simulateMessage(patch(v1, v2));
    await wrapper.vm.$nextTick();
    expect(lastFrame(postSpy)).toMatchObject({ patch: patch(v1, v2).patch, winners: [] });
    expect(lastView(postSpy)).toBeUndefined();

    window.dispatchEvent(new MessageEvent('message', { source: (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow, data: { source: 'shufflewick-game', type: 'request-state' } }));
    await wrapper.vm.$nextTick();
    expect(lastView(postSpy)).toEqual(v2);
  });

  it('asks the host for the whole view when a patch is against a view it does not hold', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);
    ws.simulateMessage(full(v1));
    ws.send.mockClear();
    ws.simulateMessage(patch(v2, v3));
    await wrapper.vm.$nextTick();
    expect(ws.send.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([{ type: 'getState' }]);
    expect(lastView(postSpy)).toEqual(v1);
  });
});

describe('DevHost — debugging availability', () => {
  const availability = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls
      .map((c) => c[0] as { type?: string; available?: boolean })
      .filter((m) => m.type === 'dev-debug-available')
      .map((m) => m.available);

  it('hides the Debug buttons and tells the game when the host turns debugging off, and shows them again when it comes back', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);
    expect(wrapper.findAll('[data-testid="debug-toggle"]').length).toBeGreaterThan(0);

    ws.simulateMessage({ ...SEAT_LOBBY, debug: false });
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('[data-testid="debug-toggle"]')).toHaveLength(0);
    expect(availability(postSpy).at(-1)).toBe(false);

    ws.simulateMessage({ ...SEAT_LOBBY, debug: true });
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('[data-testid="debug-toggle"]').length).toBeGreaterThan(0);
    expect(availability(postSpy).at(-1)).toBe(true);
  });

  it('does not open the panel from a debugToggle host message while debugging is off', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    const postSpy = spyOnIframePostMessage(wrapper);
    ws.simulateMessage({ ...SEAT_LOBBY, debug: false });
    await wrapper.vm.$nextTick();

    ws.simulateMessage({ type: 'debugToggle' });
    await wrapper.vm.$nextTick();
    expect(postSpy.mock.calls.filter((c) => (c[0] as { type?: string }).type === 'dev-debug-toggle')).toHaveLength(0);
  });

  it('tells a reloaded game page the current availability', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.simulateMessage({ ...SEAT_LOBBY, debug: false });
    await wrapper.vm.$nextTick();
    const postSpy = spyOnIframePostMessage(wrapper);

    await wrapper.find('iframe').trigger('load');
    expect(availability(postSpy)).toEqual([false]);
  });
});

describe('DevHost — replay after a seat change with no state', () => {
  const replayed = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.type === 'init' || m.type === 'game_state');

  async function seatTwoWithoutState() {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.simulateMessage({ type: 'game_state', view: { seat: 1 }, isComplete: false, winners: [], isDraw: false });
    ws.simulateMessage({ type: 'init', seat: 2 });
    await wrapper.vm.$nextTick();
    return { wrapper, postSpy: spyOnIframePostMessage(wrapper) };
  }

  it('a frame reload replays seat 2 alone, never with seat 1 view', async () => {
    const { wrapper, postSpy } = await seatTwoWithoutState();
    await wrapper.find('iframe').trigger('load');
    expect(replayed(postSpy)).toEqual([expect.objectContaining({ type: 'init', seat: 2 })]);
  });

  it('a Retry replays seat 2 alone, never with seat 1 view', async () => {
    const { wrapper, postSpy } = await seatTwoWithoutState();
    window.dispatchEvent(new MessageEvent('message', { source: (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow, data: { source: 'shufflewick-game', type: 'request-state' } }));
    await wrapper.vm.$nextTick();
    expect(replayed(postSpy)).toEqual([expect.objectContaining({ type: 'init', seat: 2 })]);
  });

  it('an init for the same seat keeps its cached view for a frame reload', async () => {
    const wrapper = await mountAndActivate();
    const ws = mockWsInstance!;
    ws.simulateMessage({ type: 'init', seat: 1 });
    ws.simulateMessage({ type: 'game_state', view: { seat: 1 }, isComplete: false, winners: [], isDraw: false });
    ws.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    const postSpy = spyOnIframePostMessage(wrapper);
    await wrapper.find('iframe').trigger('load');
    expect(replayed(postSpy)).toEqual([
      expect.objectContaining({ type: 'init', seat: 1 }),
      expect.objectContaining({ type: 'game_state', view: { seat: 1 } }),
    ]);
  });

  it('a frame reload after seat 2 state arrives replays seat 2 with its own view', async () => {
    const { wrapper, postSpy } = await seatTwoWithoutState();
    mockWsInstance!.simulateMessage({ type: 'game_state', view: { seat: 2 }, isComplete: false, winners: [], isDraw: false });
    postSpy.mockClear();
    await wrapper.find('iframe').trigger('load');
    expect(replayed(postSpy)).toEqual([
      expect.objectContaining({ type: 'init', seat: 2 }),
      expect.objectContaining({ type: 'game_state', view: { seat: 2 } }),
    ]);
  });
});

describe('DevHost — safe areas (#1611)', () => {
  it('sends the frame its safe areas once the game says it is listening, not on load', async () => {
    const wrapper = await mountAndActivate();
    const postSpy = spyOnIframePostMessage(wrapper);
    const safeAreas = () => postSpy.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.type === 'safe_area');
    // This page's own probe: the file's other tests leave their pages mounted.
    [...document.querySelectorAll<HTMLElement>('.bsg-safe-area-probe')].at(-1)!.style.padding = '47px 0px 34px 0px';

    await wrapper.find('iframe').trigger('load');
    expect(safeAreas()).toEqual([]);
    window.dispatchEvent(new MessageEvent('message', {
      source: wrapper.find('iframe').element.contentWindow, data: { source: 'shufflewick-game', type: 'game_ready' },
    }));
    expect(safeAreas()).toEqual([{ source: 'shufflewick', type: 'safe_area', top: 47, right: 0, bottom: 0, left: 0 }]);
    wrapper.unmount();
  });
});

describe('DevHost — run outcome relay (#2021)', () => {
  it('relays outcome on game_state messages to the iframe and omits it when absent', async () => {
    const wrapper = await mountAndActivate();
    const postSpy = spyOnIframePostMessage(wrapper);
    const ws = mockWsInstance!;

    ws.simulateMessage({
      type: 'game_state',
      view: { seat: 1 },
      isComplete: false,
      winners: [],
      isDraw: false,
      deadlineAt: null,
      watchEndsAt: null,
      reofferAt: null,
      serverNow: 1000,
      seed: 's1',
    });
    const runningMsg = postSpy.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(runningMsg.type).toBe('game_state');
    expect('outcome' in runningMsg).toBe(false);

    ws.simulateMessage({
      type: 'game_state',
      view: { seat: 1 },
      isComplete: true,
      winners: [],
      isDraw: false,
      outcome: { score: 7, summary: '7/8 souls' },
      deadlineAt: null,
      watchEndsAt: null,
      reofferAt: null,
      serverNow: 2000,
      seed: 's1',
    });
    const finishedMsg = postSpy.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(finishedMsg.type).toBe('game_state');
    expect(finishedMsg.outcome).toEqual({ score: 7, summary: '7/8 souls' });
    wrapper.unmount();
  });
});

describe('DevHost — firstTurnTip and gameId in init (#2024)', () => {
  it('forwards gameId and firstTurnTip in init on seat assignment, iframe load, and request-state', async () => {
    const tip = 'Place one stone on any empty hex to connect your sides.';
    const wrapper = mount(DevHost, {
      props: { config: { ...TEST_CONFIG, gameId: 'hex', firstTurnTip: tip } },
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
    const postSpy = spyOnIframePostMessage(wrapper);

    ws.simulateMessage({ type: 'init', seat: 2 });
    await wrapper.vm.$nextTick();
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'shufflewick', type: 'init', seat: 2, gameId: 'hex', firstTurnTip: tip }),
      '*',
    );

    postSpy.mockClear();
    await wrapper.find('iframe').trigger('load');
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'shufflewick', type: 'init', seat: 2, gameId: 'hex', firstTurnTip: tip }),
      '*',
    );

    postSpy.mockClear();
    window.dispatchEvent(new MessageEvent('message', {
      source: (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow,
      data: { source: 'shufflewick-game', type: 'request-state' },
    }));
    await wrapper.vm.$nextTick();
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'shufflewick', type: 'init', seat: 2, gameId: 'hex', firstTurnTip: tip }),
      '*',
    );
    wrapper.unmount();
  });
});
