// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import DevHost from './DevHost.vue';
import type { DevHostConfig } from './config-types.js';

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
  gameOptions: [
    {
      id: 'difficulty',
      type: 'select',
      label: 'Difficulty',
      default: 'easy',
      choices: [
        { value: 'easy', label: 'Easy' },
        { value: 'hard', label: 'Hard' },
      ],
    },
  ],
  playerOptions: [],
  presets: [
    {
      name: 'Quick Match',
      description: 'Fast hard game',
      options: { difficulty: 'hard' },
    },
  ],
  colorPalette: [],
  gameUrl: 'http://localhost:3000/game',
};

const SEAT_LOBBY = {
  type: 'lobby',
  seats: [{ seat: 1, held: false, mine: false, name: '', connected: false }],
  scenarios: ['Surgeon heals in a fight'],
  scenario: null,
};

async function mountInLobby(): Promise<VueWrapper> {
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
  return wrapper;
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

describe('DevHost — lobby gameOption/preset selector (D13)', () => {
  it('renders a control for the declared gameOption in the lobby claim area', async () => {
    const wrapper = await mountInLobby();
    const claim = wrapper.find('.lobby__claim');
    expect(claim.exists()).toBe(true);

    const optionControl = wrapper.find('[data-testid="lobby-option-difficulty"]');
    expect(optionControl.exists()).toBe(true);
  });

  it('renders a picker for the declared preset in the lobby claim area', async () => {
    const wrapper = await mountInLobby();
    const presetControl = wrapper.find('[data-testid="lobby-preset-picker"]');
    expect(presetControl.exists()).toBe(true);
    expect(wrapper.html()).toContain('Quick Match');
  });

  it('choosing difficulty=hard and applying sends {type:configure, gameOptions:{difficulty:"hard"}}', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    const select = wrapper.find('[data-testid="lobby-option-difficulty"]');
    expect(select.exists()).toBe(true);
    await select.setValue('hard');

    const applyBtn = wrapper.find('[data-testid="lobby-apply-options"]');
    expect(applyBtn.exists()).toBe(true);
    await applyBtn.trigger('click');
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    const configureFrame = frames.find((f) => f.type === 'configure');
    expect(configureFrame).toBeDefined();
    expect(configureFrame.gameOptions).toEqual({ difficulty: 'hard' });
  });

  it('selecting the preset fills the option selector with the preset bundle and applying sends the preset name', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.send.mockClear();

    const presetPicker = wrapper.find('[data-testid="lobby-preset-picker"]');
    expect(presetPicker.exists()).toBe(true);
    await presetPicker.setValue('Quick Match');
    await wrapper.vm.$nextTick();

    const select = wrapper.find('[data-testid="lobby-option-difficulty"]');
    expect((select.element as HTMLSelectElement).value).toBe('hard');

    const applyBtn = wrapper.find('[data-testid="lobby-apply-options"]');
    await applyBtn.trigger('click');
    await wrapper.vm.$nextTick();

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    const configureFrame = frames.find((f) => f.type === 'configure');
    expect(configureFrame).toBeDefined();
    expect(configureFrame.preset).toBe('Quick Match');
  });
});

describe('DevHost: the lobby lists the game\'s scenarios and starts from the one picked (#1988)', () => {
  const sentConfigure = (ws: MockWS) =>
    ws.send.mock.calls.map((c) => JSON.parse(c[0] as string)).find((f) => f.type === 'configure');

  it('offers the normal start and each scenario', async () => {
    const wrapper = await mountInLobby();
    const picker = wrapper.find('[data-testid="lobby-scenario-picker"]');
    expect(picker.findAll('option').map((o) => o.text())).toEqual(['Normal start', 'Surgeon heals in a fight']);
  });

  it('Apply sends the scenario picked', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.send.mockClear();
    await wrapper.find('[data-testid="lobby-scenario-picker"]').setValue('Surgeon heals in a fight');
    await wrapper.find('[data-testid="lobby-apply-options"]').trigger('click');
    expect(sentConfigure(ws)?.scenario).toBe('Surgeon heals in a fight');
  });

  it('Apply with the normal start picked sends null, which drops the scenario', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage({ ...SEAT_LOBBY, scenario: 'Surgeon heals in a fight' });
    await wrapper.vm.$nextTick();
    ws.send.mockClear();
    await wrapper.find('[data-testid="lobby-scenario-picker"]').setValue('');
    await wrapper.find('[data-testid="lobby-apply-options"]').trigger('click');
    expect(sentConfigure(ws)?.scenario).toBeNull();
  });

  it('the picker and Table setup show the scenario the host is starting from', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage({ ...SEAT_LOBBY, scenario: 'Surgeon heals in a fight' });
    await wrapper.vm.$nextTick();
    expect((wrapper.find('[data-testid="lobby-scenario-picker"]').element as HTMLSelectElement).value).toBe('Surgeon heals in a fight');

    ws.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    await wrapper.findAll('[data-testid="table-setup-toggle"]')[0].trigger('click');
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="table-scenario"]').text()).toBe('Surgeon heals in a fight');
  });
});

describe('DevHost: Table setup starts a scenario mid-game (#1989)', () => {
  it('starts the picked scenario at once, keeping the options applied', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    await wrapper.findAll('[data-testid="table-setup-toggle"]')[0].trigger('click');
    await wrapper.vm.$nextTick();
    ws.send.mockClear();

    await wrapper.find('[data-testid="table-scenario-picker"]').setValue('Surgeon heals in a fight');
    await wrapper.find('[data-testid="table-scenario-start"]').trigger('click');

    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames).toEqual([{ type: 'configure', scenario: 'Surgeon heals in a fight' }]);
  });
});

describe('DevHost: shows the game options the host applied (#541)', () => {
  const lobbyApplying = (gameOptions: Record<string, unknown>) => ({ ...SEAT_LOBBY, gameOptions });

  it('the lobby field shows the applied value, and Apply keeps it rather than resetting to the default', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage(lobbyApplying({ difficulty: 'hard' }));
    await wrapper.vm.$nextTick();

    const select = wrapper.find('[data-testid="lobby-option-difficulty"]');
    expect((select.element as HTMLSelectElement).value).toBe('hard');

    ws.send.mockClear();
    await wrapper.find('[data-testid="lobby-apply-options"]').trigger('click');
    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames.find((f) => f.type === 'configure')?.gameOptions).toEqual({ difficulty: 'hard' });
  });

  it('Table setup shows the applied value', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage(lobbyApplying({ difficulty: 'hard' }));
    ws.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    await wrapper.findAll('[data-testid="table-setup-toggle"]')[0].trigger('click');
    await wrapper.vm.$nextTick();
    const row = wrapper.findAll('.table-setup__row').find((r) => r.find('dt').text() === 'Difficulty');
    expect(row?.find('dd').text()).toBe('Hard');
  });

  it('a lobby message that applies nothing new leaves an edit the player has not applied yet', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage(lobbyApplying({ difficulty: 'easy' }));
    await wrapper.vm.$nextTick();
    const select = wrapper.find('[data-testid="lobby-option-difficulty"]');
    await select.setValue('hard');

    ws.simulateMessage(lobbyApplying({ difficulty: 'easy' }));
    await wrapper.vm.$nextTick();
    expect((select.element as HTMLSelectElement).value).toBe('hard');
  });
});

describe('DevHost: a change the host applies later replaces what the page shows (#541)', () => {
  const lobbyApplying = (gameOptions: Record<string, unknown>) => ({ ...SEAT_LOBBY, gameOptions });

  it('a later lobby with new values replaces the field, and Table setup follows', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage(lobbyApplying({ difficulty: 'easy' }));
    await wrapper.vm.$nextTick();
    const select = wrapper.find('[data-testid="lobby-option-difficulty"]');
    expect((select.element as HTMLSelectElement).value).toBe('easy');

    ws.simulateMessage(lobbyApplying({ difficulty: 'hard' }));
    await wrapper.vm.$nextTick();
    expect((select.element as HTMLSelectElement).value).toBe('hard');

    ws.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    await wrapper.findAll('[data-testid="table-setup-toggle"]')[0].trigger('click');
    await wrapper.vm.$nextTick();
    const row = wrapper.findAll('.table-setup__row').find((r) => r.find('dt').text() === 'Difficulty');
    expect(row?.find('dd').text()).toBe('Hard');
  });

  it('a later lobby with new values clears a preset chosen earlier, so the next Apply does not send it', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    ws.simulateMessage(lobbyApplying({ difficulty: 'easy' }));
    await wrapper.vm.$nextTick();
    const presetPicker = wrapper.find('[data-testid="lobby-preset-picker"]');
    await presetPicker.setValue('Quick Match');

    ws.simulateMessage(lobbyApplying({ difficulty: 'hard' }));
    await wrapper.vm.$nextTick();
    expect((presetPicker.element as HTMLSelectElement).value).toBe('');

    ws.send.mockClear();
    await wrapper.find('[data-testid="lobby-apply-options"]').trigger('click');
    const frames = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    const configure = frames.find((f) => f.type === 'configure');
    expect(configure?.preset).toBeUndefined();
    expect(configure?.gameOptions).toEqual({ difficulty: 'hard' });
  });

  it('sends a preset with one Apply only, so a later Apply does not set the seats up again (#1544)', async () => {
    const wrapper = await mountInLobby();
    const ws = mockWsInstance!;
    await wrapper.find('[data-testid="lobby-preset-picker"]').setValue('Quick Match');
    const apply = wrapper.find('[data-testid="lobby-apply-options"]');

    ws.send.mockClear();
    await apply.trigger('click');
    await apply.trigger('click');

    const configures = ws.send.mock.calls.map((c) => JSON.parse(c[0] as string)).filter((f) => f.type === 'configure');
    expect(configures.map((f) => f.preset)).toEqual(['Quick Match', undefined]);
  });
});

const DESIGNER_CONFIG: DevHostConfig = {
  ...TEST_CONFIG,
  gameOptions: [
    ...TEST_CONFIG.gameOptions,
    { id: 'lootScale', type: 'number', label: 'Loot scale', min: 0.5, max: 2, default: 1, designerOnly: true },
  ],
};

describe('DevHost: designer-only game options (#687)', () => {
  async function mountDesigner(): Promise<VueWrapper> {
    const wrapper = mount(DevHost, { props: { config: DESIGNER_CONFIG }, attachTo: document.body });
    await wrapper.vm.$nextTick();
    mockWsInstance!.simulateOpen();
    await wrapper.vm.$nextTick();
    mockWsInstance!.simulateMessage(SEAT_LOBBY);
    await wrapper.vm.$nextTick();
    return wrapper;
  }

  it('the lobby field is marked designer-only, and the ordinary option is not', async () => {
    const wrapper = await mountDesigner();
    const fields = wrapper.findAll('.lobby__option');
    const knob = fields.find((f) => f.find('[data-testid="lobby-option-lootScale"]').exists());
    const ordinary = fields.find((f) => f.find('[data-testid="lobby-option-difficulty"]').exists());
    expect(knob?.find('[data-testid="designer-only"]').text()).toBe('Designer only');
    expect(ordinary?.find('[data-testid="designer-only"]').exists()).toBe(false);
  });

  it('Apply sends a value set for it, like any other option', async () => {
    const wrapper = await mountDesigner();
    mockWsInstance!.send.mockClear();
    await wrapper.find('[data-testid="lobby-option-lootScale"]').setValue('1.5');
    await wrapper.find('[data-testid="lobby-apply-options"]').trigger('click');
    const frames = mockWsInstance!.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames.find((f) => f.type === 'configure')?.gameOptions).toEqual({ difficulty: 'easy', lootScale: 1.5 });
  });

  it('Table setup shows its value and marks it designer-only', async () => {
    const wrapper = await mountDesigner();
    mockWsInstance!.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    await wrapper.findAll('[data-testid="table-setup-toggle"]')[0].trigger('click');
    await wrapper.vm.$nextTick();
    const row = wrapper.findAll('.table-setup__row').find((r) => r.find('dt').text().startsWith('Loot scale'));
    expect(row?.find('dd').text()).toBe('1');
    expect(row?.find('[data-testid="designer-only"]').text()).toBe('Designer only');
  });
});

const SEAT_OPTIONS_CONFIG: DevHostConfig = {
  ...TEST_CONFIG,
  playerOptions: [
    { id: 'color', type: 'color', label: 'Color', choices: [{ value: '#ff0000', label: 'Red' }] },
    { id: 'side', type: 'select', label: 'Side', default: 'north', choices: [{ value: 'north', label: 'North' }, { value: 'south', label: 'South' }] },
    { id: 'handicap', type: 'number', label: 'Handicap', default: 2, min: 0, max: 5, step: 1 },
    { id: 'ready', type: 'boolean', label: 'Ready', default: false },
    { id: 'sheriff', type: 'exclusive', label: 'Sheriff', default: 'last', choices: [{ value: 'sheriff', label: 'Sheriff' }] },
  ],
};
const personalDefaults = { side: 'north', handicap: 2, ready: false };
const SEAT_OPTIONS_LOBBY = {
  type: 'lobby',
  scenarios: [],
  scenario: null,
  seats: [
    { seat: 1, held: true, mine: true, name: 'Ann', connected: true, bot: false, playerOptions: personalDefaults },
    { seat: 2, held: false, mine: false, name: 'Seat 2', connected: false, bot: true, playerOptions: { ...personalDefaults, sheriff: 'sheriff' } },
  ],
  gameOptions: {},
};

describe("DevHost: Table setup sets each seat's player options (#1323, #1325)", () => {
  async function openSeatOptions(): Promise<VueWrapper> {
    const wrapper = mount(DevHost, { props: { config: SEAT_OPTIONS_CONFIG }, attachTo: document.body });
    await wrapper.vm.$nextTick();
    mockWsInstance!.simulateOpen();
    mockWsInstance!.simulateMessage(SEAT_OPTIONS_LOBBY);
    mockWsInstance!.simulateMessage({ type: 'init', seat: 1 });
    await wrapper.vm.$nextTick();
    await wrapper.findAll('[data-testid="table-setup-toggle"]')[0].trigger('click');
    return wrapper;
  }
  const field = (wrapper: VueWrapper, seat: number, id: string) =>
    wrapper.find(`[data-testid="seat-option-${seat}-${id}"]`).element as HTMLInputElement;

  it("shows each seat's options as the host holds them, with no colour control", async () => {
    const wrapper = await openSeatOptions();
    expect(field(wrapper, 1, 'side').value).toBe('north');
    expect(field(wrapper, 2, 'handicap').value).toBe('2');
    expect(field(wrapper, 2, 'handicap').max).toBe('5');
    expect(field(wrapper, 2, 'handicap').step).toBe('1');
    expect(field(wrapper, 1, 'ready').checked).toBe(false);
    expect([field(wrapper, 1, 'sheriff').checked, field(wrapper, 2, 'sheriff').checked]).toEqual([false, true]);
    expect(wrapper.find('[data-testid="seat-option-1-color"]').exists()).toBe(false);
  });

  it('Apply sends every seat\'s options, the exclusive option on the one seat chosen', async () => {
    const wrapper = await openSeatOptions();
    await wrapper.find('[data-testid="seat-option-1-side"]').setValue('south');
    await wrapper.find('[data-testid="seat-option-2-handicap"]').setValue('4');
    await wrapper.find('[data-testid="seat-option-2-ready"]').setValue(true);
    await wrapper.find('[data-testid="seat-option-1-sheriff"]').setValue(true);
    mockWsInstance!.send.mockClear();

    await wrapper.find('[data-testid="apply-player-options"]').trigger('click');

    const frames = mockWsInstance!.send.mock.calls.map((c) => JSON.parse(c[0] as string));
    expect(frames).toEqual([
      {
        type: 'setPlayerOptions',
        playerOptions: [
          { side: 'south', handicap: 2, ready: false, sheriff: 'sheriff' },
          { side: 'north', handicap: 4, ready: true },
        ],
      },
    ]);
  });
});
