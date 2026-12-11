// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import DevHost from './DevHost.vue';
import type { DevHostConfig } from './config-types.js';
// Type imports are erased; this links the test to the file for verify's related-tests check.
import './config-types.js';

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
  maxPlayers: 4,
  playerCount: 3,
  botSeats: [2, 3],
  botLevel: 'medium',
  gameOptions: [
    { id: 'speed', type: 'choice', label: 'Game Speed', default: 'normal', choices: [{ value: 'normal', label: 'Normal' }, { value: 'fast', label: 'Fast' }] },
  ],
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
    { seat: 1, held: true, mine: false, name: 'Alice', connected: true, bot: false },
    { seat: 2, held: false, mine: false, name: '', connected: false, bot: true },
    { seat: 3, held: false, mine: false, name: '', connected: false, bot: false },
  ],
};

async function mountDevHost(): Promise<VueWrapper> {
  const wrapper = mount(DevHost, {
    props: { config: TEST_CONFIG },
    attachTo: document.body,
  });
  await wrapper.vm.$nextTick();
  return wrapper;
}

async function activateSeat(wrapper: VueWrapper, seat = 1): Promise<void> {
  const ws = mockWsInstance!;
  ws.simulateOpen();
  await wrapper.vm.$nextTick();
  ws.simulateMessage(SEAT_LOBBY);
  await wrapper.vm.$nextTick();
  ws.simulateMessage({ type: 'init', seat });
  await wrapper.vm.$nextTick();
}

beforeEach(() => {
  mockWsInstance = null;
  vi.stubGlobal('WebSocket', FakeWebSocket);
  // jsdom has no layout observer; the dev host watches its frame's box (#1611).
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', reload: vi.fn() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('DevHost — seat switcher menu (presence + follow)', () => {
  async function openMenu(wrapper: Awaited<ReturnType<typeof mountDevHost>>) {
    await wrapper.find('.dev-chrome__badge--btn').trigger('click');
    await wrapper.vm.$nextTick();
  }

  it('lists "Follow active seat" as the first menu option', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);
    await openMenu(wrapper);

    const items = wrapper.findAll('.seat-switcher-menu__item');
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items[0].text()).toContain('Follow active seat');
  });

  it('shows a connection dot and name per seat', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);
    await openMenu(wrapper);

    const dots = wrapper.findAll('.seat-switcher-menu__dot');
    expect(dots).toHaveLength(3);
    expect(dots[0].classes()).toContain('is-online');

    const items = wrapper.findAll('.seat-switcher-menu__item');
    expect(items.some((i) => i.text().includes('Alice'))).toBe(true);
  });

  it('shows the bot badge for the seats a bot plays now, from the lobby (#887)', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);
    await openMenu(wrapper);

    const badged = wrapper.findAll('.seat-switcher-menu__item').filter((i) => i.find('.seat-switcher-menu__ai').exists());
    expect(badged.map((i) => i.text())).toEqual([expect.stringContaining('Seat 2')]);
  });
});

describe.each([
  { name: 'seat menu', trigger: '[data-testid="seat-switcher"]', menu: '.seat-switcher-menu' },
  { name: '… menu', trigger: '.dev-chrome__overflow-trigger', menu: '.dev-chrome__overflow-menu' },
])('the $name closes the way a menu does', ({ trigger, menu }) => {
  async function openMenu(): Promise<VueWrapper> {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);
    await wrapper.find(trigger).trigger('click');
    expect(wrapper.find(menu).exists()).toBe(true);
    return wrapper;
  }

  it('closes on Escape', async () => {
    const wrapper = await openMenu();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(menu).exists()).toBe(false);
    wrapper.unmount();
  });

  it('marks the Escape that closes it as handled', async () => {
    const wrapper = await openMenu();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    wrapper.unmount();
  });

  it('closes on a click outside it', async () => {
    const wrapper = await openMenu();
    await wrapper.find('.dev-chrome__brand').trigger('click');
    expect(wrapper.find(menu).exists()).toBe(false);
    wrapper.unmount();
  });

  it('closes when focus leaves the page, which is what a click inside the game frame does', async () => {
    const wrapper = await openMenu();
    window.dispatchEvent(new Event('blur'));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(menu).exists()).toBe(false);
    wrapper.unmount();
  });

  it('opens and closes again from its own button', async () => {
    const wrapper = await openMenu();
    await wrapper.find(trigger).trigger('click');
    expect(wrapper.find(menu).exists()).toBe(false);
    wrapper.unmount();
  });

  it('returns focus to its own button on Escape', async () => {
    const wrapper = await openMenu();
    (wrapper.find(`${menu} button`).element as HTMLElement).focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await wrapper.vm.$nextTick();
    expect(document.activeElement).toBe(wrapper.find(trigger).element);
    wrapper.unmount();
  });

  it('leaves focus where the user put it when closed by a click outside it', async () => {
    const wrapper = await openMenu();
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    outside.focus();
    outside.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.find(menu).exists()).toBe(false);
    expect(document.activeElement).toBe(outside);
    outside.remove();
    wrapper.unmount();
  });

  it('names the list it opens with aria-controls', async () => {
    const wrapper = await openMenu();
    const id = wrapper.find(menu).attributes('id');
    expect(id).toBeTruthy();
    expect(wrapper.find(trigger).attributes('aria-controls')).toBe(id);
    wrapper.unmount();
  });
});

describe('DevHost — choosing from the … menu closes it (#664)', () => {
  const MENU = '.dev-chrome__overflow-menu';

  async function openOverflow(): Promise<VueWrapper> {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);
    const ws = mockWsInstance!;
    ws.simulateMessage({ ...SEAT_LOBBY, debug: true });
    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], isDraw: false, deadlineAt: 9_000, reofferAt: 6_000, serverNow: 4_000 });
    await wrapper.vm.$nextTick();
    await wrapper.find('.dev-chrome__overflow-trigger').trigger('click');
    expect(wrapper.find(MENU).exists()).toBe(true);
    return wrapper;
  }

  it.each(['.dev-chrome__overflow-menu', '.dev-chrome__bar-wide'])('%s offers Skip wait while the host names a re-offer, and sends skipWait', async (bar) => {
    const wrapper = await openOverflow();
    const ws = mockWsInstance!;
    ws.send.mockClear();
    await wrapper.find(`${bar} [data-testid="skip-wait"]`).trigger('click');
    expect(ws.send.mock.calls.map((c) => JSON.parse(c[0] as string))).toContainEqual({ type: 'skipWait' });

    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], isDraw: false, deadlineAt: 9_000, reofferAt: null, serverNow: 6_000 });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="skip-wait"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="fire-deadline"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it.each(['table-setup-toggle', 'debug-toggle', 'fire-deadline', 'skip-wait'])('choosing %s closes it', async (testid) => {
    const wrapper = await openOverflow();
    await wrapper.find(`${MENU} [data-testid="${testid}"]`).trigger('click');
    expect(wrapper.find(MENU).exists()).toBe(false);
    wrapper.unmount();
  });

  it('New game stays open to ask for confirmation, then closes once the restart is confirmed', async () => {
    const wrapper = await openOverflow();
    await wrapper.find(`${MENU} [data-testid="new-game"]`).trigger('click');
    expect(wrapper.find(`${MENU} [data-testid="new-game"]`).text()).toContain('Confirm restart?');

    mockWsInstance!.send.mockClear();
    await wrapper.find(`${MENU} [data-testid="new-game"]`).trigger('click');
    expect(wrapper.find(MENU).exists()).toBe(false);
    const frames = mockWsInstance!.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames.some((f) => f.type === 'restart')).toBe(true);
    wrapper.unmount();
  });

  // An armed New game must not survive the menu closing, or reopening it within 5 s would restart on one click.
  it.each([
    ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))],
    ['a click outside it', () => document.querySelector<HTMLElement>('.dev-chrome__brand')!.click()],
    ['focus leaving the page', () => window.dispatchEvent(new Event('blur'))],
    ['its own button', () => document.querySelector<HTMLElement>('.dev-chrome__overflow-trigger')!.click()],
    ['choosing Table setup', () => document.querySelector<HTMLElement>(`${MENU} [data-testid="table-setup-toggle"]`)!.click()],
  ])('closing it by %s cancels an armed New game', async (_how, close) => {
    const wrapper = await openOverflow();
    await wrapper.find(`${MENU} [data-testid="new-game"]`).trigger('click');
    close();
    await wrapper.vm.$nextTick();
    expect(wrapper.find(MENU).exists()).toBe(false);

    await wrapper.find('.dev-chrome__overflow-trigger').trigger('click');
    expect(wrapper.find(`${MENU} [data-testid="new-game"]`).text()).toContain('New game');
    expect(wrapper.find(`${MENU} [data-testid="new-game"]`).text()).not.toContain('Confirm restart?');
    wrapper.unmount();
  });

  it('an Escape while the … menu is closed leaves the bar\'s armed New game armed', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);
    const barNewGame = '.dev-chrome__bar-wide [data-testid="new-game"]';
    await wrapper.find(barNewGame).trigger('click');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(barNewGame).text()).toContain('Confirm restart?');
    wrapper.unmount();
  });
});

describe('DevHost — after a menu choice, focus goes where the choice leads (#668)', () => {
  const SEAT_TRIGGER = '[data-testid="seat-switcher"]';
  const OVERFLOW_TRIGGER = '.dev-chrome__overflow-trigger';
  const OVERFLOW = '.dev-chrome__overflow-menu';

  async function choose(wrapper: VueWrapper, selector: string): Promise<void> {
    const item = wrapper.find(selector).element as HTMLElement;
    item.focus();
    item.click();
    await flushPromises();
  }

  async function inGame(): Promise<VueWrapper> {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);
    const ws = mockWsInstance!;
    ws.simulateMessage({ ...SEAT_LOBBY, debug: true });
    ws.simulateMessage({ type: 'game_state', view: {}, isComplete: false, winners: [], isDraw: false, deadlineAt: 9_000, reofferAt: 6_000, serverNow: 4_000 });
    await wrapper.vm.$nextTick();
    return wrapper;
  }

  it('Follow active seat returns focus to the seat button', async () => {
    const wrapper = await inGame();
    await wrapper.find(SEAT_TRIGGER).trigger('click');
    await choose(wrapper, '[data-testid="follow-active-seat"]');
    expect(document.activeElement).toBe(wrapper.find(SEAT_TRIGGER).element);
    wrapper.unmount();
  });

  it('choosing the seat already held returns focus to the seat button', async () => {
    const wrapper = await inGame();
    await wrapper.find(SEAT_TRIGGER).trigger('click');
    await choose(wrapper, '.seat-switcher-menu__item--current:not([data-testid])');
    expect(document.activeElement).toBe(wrapper.find(SEAT_TRIGGER).element);
    wrapper.unmount();
  });

  it('choosing another seat puts focus on the seat button once the host has seated this page', async () => {
    const wrapper = await inGame();
    await wrapper.find(SEAT_TRIGGER).trigger('click');
    await choose(wrapper, '.seat-switcher-menu__item:not(:disabled):not([data-testid]):not(.seat-switcher-menu__item--current)');
    mockWsInstance!.simulateMessage({ type: 'joined', seat: 2 });
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.find(SEAT_TRIGGER).element);
    wrapper.unmount();
  });

  it('a seat change leaves focus alone if the user moved it while the host was seating this page', async () => {
    const wrapper = await inGame();
    await wrapper.find(SEAT_TRIGGER).trigger('click');
    await choose(wrapper, '.seat-switcher-menu__item:not(:disabled):not([data-testid]):not(.seat-switcher-menu__item--current)');
    const elsewhere = document.createElement('input');
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    mockWsInstance!.simulateMessage({ type: 'joined', seat: 2 });
    await flushPromises();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
    wrapper.unmount();
  });

  it('Back to lobby leaves focus on the page, and a later seat does not take it', async () => {
    const wrapper = await inGame();
    await wrapper.find(SEAT_TRIGGER).trigger('click');
    await choose(wrapper, '[data-testid="leave-seat"]');
    expect(wrapper.find(SEAT_TRIGGER).exists()).toBe(false);
    expect(document.activeElement).toBe(document.body);
    mockWsInstance!.simulateMessage({ type: 'joined', seat: 1 });
    await flushPromises();
    expect(document.activeElement).toBe(document.body);
    wrapper.unmount();
  });

  it.each(['fire-deadline', 'skip-wait', 'debug-toggle'])('%s in the … menu returns focus to the … button', async (testid) => {
    const wrapper = await inGame();
    await wrapper.find(OVERFLOW_TRIGGER).trigger('click');
    await choose(wrapper, `${OVERFLOW} [data-testid="${testid}"]`);
    expect(document.activeElement).toBe(wrapper.find(OVERFLOW_TRIGGER).element);
    wrapper.unmount();
  });

  it('a confirmed New game returns focus to the … button', async () => {
    const wrapper = await inGame();
    await wrapper.find(OVERFLOW_TRIGGER).trigger('click');
    await choose(wrapper, `${OVERFLOW} [data-testid="new-game"]`);
    expect(document.activeElement).toBe(wrapper.find(`${OVERFLOW} [data-testid="new-game"]`).element);
    await choose(wrapper, `${OVERFLOW} [data-testid="new-game"]`);
    expect(document.activeElement).toBe(wrapper.find(OVERFLOW_TRIGGER).element);
    wrapper.unmount();
  });

  it('opening Table setup puts focus on its first control', async () => {
    const wrapper = await inGame();
    await wrapper.find(OVERFLOW_TRIGGER).trigger('click');
    await choose(wrapper, `${OVERFLOW} [data-testid="table-setup-toggle"]`);
    expect(document.activeElement).toBe(wrapper.find('[data-testid="deal-seed"]').element);
    wrapper.unmount();
  });

  it('closing Table setup from the … menu returns focus to the … button', async () => {
    const wrapper = await inGame();
    await wrapper.find('.dev-chrome__bar-wide [data-testid="table-setup-toggle"]').trigger('click');
    await wrapper.find(OVERFLOW_TRIGGER).trigger('click');
    await choose(wrapper, `${OVERFLOW} [data-testid="table-setup-toggle"]`);
    expect(wrapper.find('.table-setup').exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.find(OVERFLOW_TRIGGER).element);
    wrapper.unmount();
  });
});

it('an Escape with no menu open leaves focus where it is', async () => {
  const wrapper = await mountDevHost();
  await activateSeat(wrapper);
  const toggle = wrapper.find('.dev-chrome__bar-wide [data-testid="table-setup-toggle"]');
  await toggle.trigger('click');
  (toggle.element as HTMLElement).focus();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await wrapper.vm.$nextTick();
  expect(toggle.attributes('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle.element);
  wrapper.unmount();
});

it('marks the Escape that closes Table setup as handled, and one with nothing open not', async () => {
  const wrapper = await mountDevHost();
  await activateSeat(wrapper);
  await wrapper.find('.dev-chrome__bar-wide [data-testid="table-setup-toggle"]').trigger('click');
  const closing = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  document.dispatchEvent(closing);
  await wrapper.vm.$nextTick();
  const idle = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  document.dispatchEvent(idle);
  expect([closing.defaultPrevented, idle.defaultPrevented]).toEqual([true, false]);
  wrapper.unmount();
});

describe('DevHost — seat switcher', () => {
  it('has a seat switcher button in-game', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper);

    expect(wrapper.find('.dev-chrome__seat-switcher').exists()).toBe(true);
  });

  it('switchSeat sends leave then join in order', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper, 1);

    const ws = mockWsInstance!;
    ws.send.mockClear();

    await (wrapper.vm as unknown as { switchSeat(n: number): void }).switchSeat(2);
    await wrapper.vm.$nextTick();

    const calls = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls[0]).toMatchObject({ type: 'leave' });
    expect(calls[1]).toMatchObject({ type: 'join', seat: 2 });
  });

  it('auto-disables follow when manually switching seats', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper, 1);

    const ws = mockWsInstance!;
    ws.simulateMessage({ type: 'follow', enabled: true });
    await wrapper.vm.$nextTick();

    ws.send.mockClear();

    await (wrapper.vm as unknown as { switchSeat(n: number): void }).switchSeat(2);
    await wrapper.vm.$nextTick();

    const calls = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(calls[0]).toMatchObject({ type: 'follow', enabled: false });
    const leaveIdx = calls.findIndex((c) => c.type === 'leave');
    const joinIdx = calls.findIndex((c) => c.type === 'join');
    expect(leaveIdx).toBeGreaterThanOrEqual(0);
    expect(joinIdx).toBeGreaterThan(leaveIdx);
  });

  it('Back to lobby (data-testid=leave-seat) leaves the seat and returns to the lobby picker (F-18)', async () => {
    const wrapper = mount(DevHost, {
      props: {
        config: {
          ...TEST_CONFIG,
          presets: [{ name: 'Quick', options: { speed: 'fast' } }],
        },
      },
      attachTo: document.body,
    });
    await wrapper.vm.$nextTick();
    await activateSeat(wrapper, 1);

    expect(wrapper.find('.dev-chrome__seat-switcher').exists()).toBe(true);
    expect(wrapper.find('[data-testid="lobby-preset-picker"]').exists()).toBe(false);

    const ws = mockWsInstance!;
    ws.send.mockClear();

    await wrapper.find('.dev-chrome__badge--btn').trigger('click');
    await wrapper.vm.$nextTick();
    const leave = wrapper.find('[data-testid="leave-seat"]');
    expect(leave.exists()).toBe(true);
    await leave.trigger('click');
    await wrapper.vm.$nextTick();

    const calls = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(calls.some((c) => c.type === 'leave')).toBe(true);
    expect((wrapper.vm as unknown as { mySeat: number | null }).mySeat).toBeNull();
    expect(wrapper.find('[data-testid="lobby-preset-picker"]').exists()).toBe(true);
  });

  it('does not switch to the current seat (no-op)', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper, 1);

    const ws = mockWsInstance!;
    ws.send.mockClear();

    await (wrapper.vm as unknown as { switchSeat(n: number): void }).switchSeat(1);
    await wrapper.vm.$nextTick();

    const calls = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    const leaveCall = calls.find((c) => c.type === 'leave');
    expect(leaveCall).toBeUndefined();
  });
});

describe('DevHost — debug:switch-seat from the Debug panel (#525)', () => {
  function postSwitch(wrapper: VueWrapper, seat: number): void {
    window.dispatchEvent(
      new MessageEvent('message', {
        source: (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow,
        data: { source: 'shufflewick-game', type: 'server_request', requestId: 'req-s', op: 'debug:switch-seat', payload: { seat } },
      }),
    );
  }

  it('switches to the asked seat the way the seat switcher does', async () => {
    const wrapper = await mountDevHost();
    await activateSeat(wrapper, 1);
    const ws = mockWsInstance!;
    ws.send.mockClear();

    postSwitch(wrapper, 3);
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames[0]).toMatchObject({ type: 'leave' });
    expect(frames[1]).toMatchObject({ type: 'join', seat: 3 });
    expect(frames.find((f) => f.type === 'server_request')).toBeUndefined();
    wrapper.unmount();
  });
});

describe('DevHost — seat picker colours (#1569)', () => {
  const RED = { value: '#E74C3C', label: 'Red' };
  const BLUE = { value: '#3498DB', label: 'Blue' };

  async function pickerWith(colorPalette: DevHostConfig['colorPalette'], seatCount: number): Promise<VueWrapper> {
    const wrapper = mount(DevHost, { props: { config: { ...TEST_CONFIG, colorPalette } }, attachTo: document.body });
    await wrapper.vm.$nextTick();
    mockWsInstance!.simulateOpen();
    mockWsInstance!.simulateMessage({
      type: 'lobby',
      scenarios: [],
      scenario: null,
      seats: Array.from({ length: seatCount }, (_, i) =>
        i === 0
          ? { seat: 1, held: true, mine: false, name: 'Alice', connected: true, color: RED.value }
          : { seat: i + 1, held: false, mine: false, name: '', connected: false }),
    });
    await wrapper.vm.$nextTick();
    return wrapper;
  }

  const swatch = (wrapper: VueWrapper, label: string) => wrapper.find(`.color-swatch[aria-label="${label}"]`);

  it('does not let a colour another seat holds be picked', async () => {
    const wrapper = await pickerWith([RED, BLUE], 2);
    expect(swatch(wrapper, 'Red').attributes('disabled')).toBeDefined();
    expect(swatch(wrapper, 'Blue').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('lets seats share a colour once the table has more seats than the palette has colours', async () => {
    const wrapper = await pickerWith([RED, BLUE], 3);
    expect(swatch(wrapper, 'Red').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('lets the viewer pick the colour of a seat they hold (#1569 review F3)', async () => {
    const wrapper = mount(DevHost, { props: { config: { ...TEST_CONFIG, colorPalette: [RED, BLUE] } }, attachTo: document.body });
    await wrapper.vm.$nextTick();
    mockWsInstance!.simulateOpen();
    mockWsInstance!.simulateMessage({
      type: 'lobby',
      scenarios: [],
      scenario: null,
      seats: [
        { seat: 1, held: true, mine: true, name: 'Me', connected: false, color: RED.value },
        { seat: 2, held: false, mine: false, name: '', connected: false },
      ],
    });
    await wrapper.vm.$nextTick();
    (wrapper.vm as unknown as { mySeat: number | null }).mySeat = null;
    await wrapper.vm.$nextTick();
    expect(swatch(wrapper, 'Red').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('says the colour picked applies from the next game', async () => {
    const wrapper = await pickerWith([RED, BLUE], 2);
    expect(wrapper.find('.lobby__colors').text()).toContain('from the next game');
    wrapper.unmount();
  });
});
