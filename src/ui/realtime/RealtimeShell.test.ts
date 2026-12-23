// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, markRaw, nextTick, onUnmounted, ref, watchEffect, type PropType, type Slot } from 'vue';
import RealtimeShell from './RealtimeShell.vue';
import PlayShell from '../components/PlayShell.vue';
import type { RealtimeControl } from './controls.js';
import { FakeSocket } from '../../realtime/fake-browser.test-helper.js';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';
import { INPUT_DELAY_STEPS, REALTIME_BRIDGE_SOURCE, REALTIME_HOST_PARAM, REALTIME_PROTOCOL_VERSION } from '../../realtime/protocol.js';
import type { RealtimeView } from '../../realtime/index.js';
import { DEFAULT_COLOR_PALETTE } from '../seat-defaults.js';
import { useHideChrome } from '../composables/hideChrome.js';
import { useMenuCommands } from '../composables/menuCommands.js';
import { useHandedness } from '../composables/handedness.js';
import { definePlayerPreferences } from '../player-preferences.js';
import { turnActionPanelOn } from '../composables/actionPanel.test-helper.js';
import { createTouchDpad, type DpadDirections } from '../../client/touch-dpad.js';
import { handedness } from '../../client/handedness.js';
import { fakeViewport } from '../composables/fake-viewport.test-helper.js';

const CONTROLS: readonly RealtimeControl[] = [
  { name: 'up', label: 'Up', keys: ['ArrowUp'] },
  { name: 'down', label: 'Down', keys: ['ArrowDown'] },
  { name: 'left', label: 'Left', keys: ['ArrowLeft'] },
  { name: 'right', label: 'Right', keys: ['ArrowRight'] },
  { name: 'push', label: 'Push', keys: ['Space'] },
];
const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;

function input(active: readonly string[]): ShoveInput | null {
  const move = DIRECTIONS.find((direction) => direction === active.find((name) => name !== 'push'));
  const push = active.includes('push');
  if (move === undefined && !push) return null;
  return { ...(move === undefined ? {} : { move }), ...(push ? { push } : {}) };
}

const Board = markRaw(defineComponent({
  props: {
    view: { type: Object as PropType<RealtimeView<ShoveState>>, required: true },
    held: { type: Array as PropType<readonly string[]>, required: true },
  },
  setup: (props) => () => h('div', {
    class: 'board',
    'data-held': props.held.join(','),
    'data-pawn': `${props.view.current.pawns[0].x},${props.view.current.pawns[0].y}`,
  }),
}));

interface TouchSlot {
  held: readonly string[];
  hold(holder: string, control: string | readonly string[] | null): void;
}

// A game's diagonal touch D-pad: it holds through the shell's input state and lights the newest held vertical and horizontal.
const DiagonalPad = markRaw(defineComponent({
  props: {
    held: { type: Array as PropType<readonly string[]>, required: true },
    hold: { type: Function as PropType<TouchSlot['hold']>, required: true },
  },
  setup(props) {
    const dpad = createTouchDpad({ diagonals: true, onChange: (directions) => props.hold('touch-dpad', directions) });
    watchEffect(() => {
      const vertical = props.held.find((name) => name === 'up' || name === 'down');
      const horizontal = props.held.find((name) => name === 'left' || name === 'right');
      const shown: DpadDirections | null = vertical && horizontal ? [vertical, horizontal]
        : vertical ? [vertical] : horizontal ? [horizontal] : null;
      dpad.show(shown);
    });
    onUnmounted(dpad.destroy);
    return () => h('div', { ref: (el) => (el as HTMLElement | null)?.append(dpad.element) });
  },
}));

let frames: Array<(now: number) => void> = [];
const shells: VueWrapper[] = [];

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = () => {};
});
beforeEach(() => {
  FakeSocket.opened = [];
  frames = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => frames.push(callback));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  localStorage.clear();
  turnActionPanelOn();
});
afterEach(() => {
  shells.splice(0).forEach((shell) => shell.unmount());
  vi.unstubAllGlobals();
});

const socket = () => FakeSocket.opened.at(-1)!;
const match = { id: 'm-1', seed: 's', seats: 2 };
let stepIndex = 0;

async function frame(): Promise<void> {
  const due = frames;
  frames = [];
  for (const callback of due) callback(stepIndex * 50);
  await nextTick();
}

interface Options {
  status?: { paused: boolean; stepsPerSecond: number };
  props?: Record<string, unknown>;
  slots?: Record<string, Slot>;
}

async function joined(seat: number | null, { status = { paused: false, stepsPerSecond: 20 }, props = {}, slots = {} }: Options = {}) {
  const shell = mount(RealtimeShell, {
    props: { game: shove, displayName: 'Shove', controls: CONTROLS, input, board: Board, ...props },
    slots,
    attachTo: document.body,
  });
  shells.push(shell);
  stepIndex = 0;
  socket().open();
  socket().receive({ type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat, base: { from: 'setup' }, steps: [], status });
  await frame();
  return shell;
}

// The relay's next step, with what each seat sent for it, and the input this page sent in answer, if any.
async function step(inputs: Record<number, ShoveInput> = {}, bots: readonly number[] = []): Promise<ShoveInput | null> {
  const before = socket().sent.length;
  socket().receive({ type: 'step', index: stepIndex, step: { inputs, ...(bots.length === 0 ? {} : { bots }), reveal: 0 } });
  stepIndex += 1;
  await frame();
  const sent = socket().sent.slice(before) as Array<{ type: string; step: number; input: ShoveInput }>;
  const inputs_ = sent.filter((message) => message.type === 'input');
  if (inputs_.length === 0) return null;
  expect(inputs_[0].step).toBe(stepIndex - 1 + INPUT_DELAY_STEPS);
  return inputs_[0].input;
}

const button = (shell: VueWrapper, name: string) => shell.get(`[data-bs-control="${name}"]`);
const board = (shell: VueWrapper) => shell.get('.board');
const pointer = (type: string, target: Element, id = 1) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, button: 0, pointerType: 'touch' }));
// jsdom has no Touch, so the touch a browser sends alongside the pointer is a plain record.
function touch(type: 'touchstart' | 'touchend' | 'touchcancel', target: Element, identifier: number): void {
  const event = new TouchEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'changedTouches', { value: [{ identifier, target }] });
  target.dispatchEvent(event);
}
const key = (type: string, target: EventTarget, code: string) =>
  target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, code }));

describe('RealtimeShell, a real-time game on the shared chrome (#1928)', () => {
  it('draws a row for each seat, the viewer\'s seat at the head of the bar, and every control in the Action Panel', async () => {
    const shell = await joined(1);
    expect(shell.get('[data-testid="bs-seats"] .side-scroll').text()).toMatch(/Seat 1.*Seat 2/);
    expect(shell.find('[data-testid="bs-actionbar"] .turn-token').exists()).toBe(true);
    expect(shell.findAll('[data-bs-control]').map((control) => control.text().split(/\s/)[0])).toEqual(['Up', 'Down', 'Left', 'Right', 'Push']);
  });

  it.each([
    ['up', { move: 'up' }],
    ['down', { move: 'down' }],
    ['left', { move: 'left' }],
    ['right', { move: 'right' }],
    ['push', { push: true }],
  ] as const)('sends %s while its panel button is held, and shows it held and released on the panel and board alike', async (name, sent) => {
    const shell = await joined(1);
    pointer('pointerdown', button(shell, name).element);
    await nextTick();
    expect(button(shell, name).attributes('aria-pressed')).toBe('true');
    expect(board(shell).attributes('data-held')).toBe(name);
    expect(await step()).toEqual(sent);
    expect(await step()).toEqual(sent);
    pointer('pointerup', button(shell, name).element);
    await nextTick();
    expect(button(shell, name).attributes('aria-pressed')).toBe('false');
    expect(board(shell).attributes('data-held')).toBe('');
    expect(await step()).toBeNull();
  });

  it('moves the board\'s pawn once the relay plays the input, a delay after the press', async () => {
    const shell = await joined(1);
    pointer('pointerdown', button(shell, 'down').element);
    const sent = await step();
    pointer('pointerup', button(shell, 'down').element);
    for (let index = 1; index < INPUT_DELAY_STEPS; index += 1) await step();
    expect(board(shell).attributes('data-pawn')).toBe('0,0');
    await step({ 1: sent! });
    expect(board(shell).attributes('data-pawn')).toBe('0,1');
  });

  it('sends a tap that starts and ends between two steps once', async () => {
    const shell = await joined(1);
    pointer('pointerdown', button(shell, 'right').element);
    pointer('pointerup', button(shell, 'right').element);
    expect(await step()).toEqual({ move: 'right' });
    expect(await step()).toBeNull();
  });

  it('holds a movement button with Space while it has focus, and pushes with no Space of its own', async () => {
    const shell = await joined(1);
    const up = button(shell, 'up').element as HTMLButtonElement;
    up.focus();
    key('keydown', up, 'Space');
    await nextTick();
    expect(button(shell, 'up').attributes('aria-pressed')).toBe('true');
    expect(button(shell, 'push').attributes('aria-pressed')).toBe('false');
    expect(await step()).toEqual({ move: 'up' });
    key('keyup', up, 'Space');
    expect(await step()).toBeNull();
  });

  it('holds a control with its key, anywhere on the page, and shows it held on the panel', async () => {
    const shell = await joined(1);
    key('keydown', document.body, 'Space');
    await nextTick();
    expect(button(shell, 'push').attributes('aria-pressed')).toBe('true');
    expect(await step()).toEqual({ push: true });
    key('keyup', document.body, 'Space');
    expect(await step()).toBeNull();
  });

  // A Mac browser sends no keyup for a key let go while Cmd is down, so no key may hold a control past Cmd going down.
  const cmd = (target: EventTarget) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'MetaLeft', key: 'Meta', metaKey: true }));

  it('lets go of a key held when Cmd goes down, as its keyup may never come (#2156)', async () => {
    const shell = await joined(1);
    key('keydown', document.body, 'ArrowUp');
    expect(await step()).toEqual({ move: 'up' });
    cmd(document.body);
    await nextTick();
    expect(button(shell, 'up').attributes('aria-pressed')).toBe('false');
    expect(await step()).toBeNull();
  });

  it('lets go of a panel button held by Space when Cmd goes down (#2156)', async () => {
    const shell = await joined(1);
    const up = button(shell, 'up').element as HTMLButtonElement;
    up.focus();
    key('keydown', up, 'Space');
    expect(await step()).toEqual({ move: 'up' });
    cmd(up);
    await nextTick();
    expect(button(shell, 'up').attributes('aria-pressed')).toBe('false');
    expect(await step()).toBeNull();
  });

  it('leaves a key pressed with Cmd down to the browser as a shortcut, and holds no control with it (#2156)', async () => {
    const shell = await joined(1);
    const shortcut = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'ArrowUp', metaKey: true });
    document.body.dispatchEvent(shortcut);
    expect(shortcut.defaultPrevented).toBe(false);
    const up = button(shell, 'up').element as HTMLButtonElement;
    up.focus();
    const activate = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Enter', metaKey: true });
    up.dispatchEvent(activate);
    expect(activate.defaultPrevented).toBe(false);
    expect(await step()).toBeNull();
  });

  it('leaves a Ctrl or Alt shortcut to the browser even when its key is bound, and holds no control with it (#2182)', async () => {
    const shell = await joined(1, { props: { controls: [...CONTROLS, { name: 'jump', label: 'Jump', keys: ['KeyR'] }] } });
    const reload = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyR', ctrlKey: true });
    document.body.dispatchEvent(reload);
    const back = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'ArrowLeft', altKey: true });
    document.body.dispatchEvent(back);
    const up = button(shell, 'up').element as HTMLButtonElement;
    up.focus();
    const menu = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Space', altKey: true });
    up.dispatchEvent(menu);
    expect([reload, back, menu].map((event) => event.defaultPrevented)).toEqual([false, false, false]);
    await nextTick();
    expect(button(shell, 'up').attributes('aria-pressed')).toBe('false');
    expect(await step()).toBeNull();
  });

  it('makes no tap of the click a browser gives a focused panel button for Ctrl+Enter (#2182 review)', async () => {
    const shell = await joined(1);
    const up = button(shell, 'up').element as HTMLButtonElement;
    up.focus();
    up.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Enter', ctrlKey: true }));
    up.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0, ctrlKey: true }));
    expect(await step()).toBeNull();
  });

  it('keeps the repeats of a held key from the browser after Alt goes down, as the control is still held (#2182 review)', async () => {
    await joined(1);
    key('keydown', document.body, 'ArrowDown');
    const repeat = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'ArrowDown', altKey: true, repeat: true });
    document.body.dispatchEvent(repeat);
    expect(repeat.defaultPrevented).toBe(true);
    expect(await step()).toEqual({ move: 'down' });
  });

  it('leaves the release of a key it took to the browser once the page lost focus and let go of it (#2156)', async () => {
    await joined(1);
    key('keydown', document.body, 'Space');
    window.dispatchEvent(new Event('blur'));
    const release = new KeyboardEvent('keyup', { bubbles: true, cancelable: true, code: 'Space' });
    document.body.dispatchEvent(release);
    expect(release.defaultPrevented).toBe(false);
  });

  it('keeps a pointer hold on a panel button when Cmd goes down (#2156)', async () => {
    const shell = await joined(1);
    pointer('pointerdown', button(shell, 'down').element);
    expect(await step()).toEqual({ move: 'down' });
    cmd(document.body);
    expect(await step()).toEqual({ move: 'down' });
  });

  it('keeps a mouse press on a panel button from taking focus, so Space still reaches the game', async () => {
    const shell = await joined(1);
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    button(shell, 'right').element.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('gives Space to the game after a mouse click left a chrome button focused, and to the button when the keyboard focused it', async () => {
    const shell = await joined(1);
    const toggle = shell.get('.side-edge').element as HTMLButtonElement;
    toggle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    toggle.focus();
    const clicked = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Space' });
    toggle.dispatchEvent(clicked);
    expect(clicked.defaultPrevented).toBe(true);
    expect(await step()).toEqual({ push: true });
    key('keyup', toggle, 'Space');

    toggle.blur();
    toggle.focus();
    const tabbed = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Space' });
    toggle.dispatchEvent(tabbed);
    expect(tabbed.defaultPrevented).toBe(false);
  });

  it('leaves the arrow keys to the players area the keyboard focused, so they scroll it, and gives them to the game after a click focused it (#2152)', async () => {
    const shell = await joined(1);
    const area = shell.get('.side-scroll').element as HTMLElement;
    area.focus();
    const tabbed = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'ArrowDown' });
    area.dispatchEvent(tabbed);
    expect(tabbed.defaultPrevented).toBe(false);
    expect(await step()).toBeNull();
    key('keyup', area, 'ArrowDown');

    area.blur();
    area.querySelector('.player-card')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    area.focus();
    const clicked = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'ArrowDown' });
    area.dispatchEvent(clicked);
    expect(clicked.defaultPrevented).toBe(true);
    expect(await step()).toEqual({ move: 'down' });
  });

  it('leaves a watcher\'s keys to the browser', async () => {
    await joined(null);
    const arrow = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'ArrowDown' });
    document.body.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(false);
  });

  it('takes new controls the game passes, and offers them in the panel', async () => {
    const shell = await joined(1);
    await shell.setProps({ controls: [...CONTROLS, { name: 'jump', label: 'Jump', keys: ['KeyJ'] }] });
    pointer('pointerdown', button(shell, 'jump').element);
    await nextTick();
    expect(button(shell, 'jump').attributes('aria-pressed')).toBe('true');
    expect(board(shell).attributes('data-held')).toBe('jump');
  });

  it('lets go of a panel button whose touch ends or is cancelled with no pointer event, as iOS Safari can (#2159)', async () => {
    const shell = await joined(1);
    pointer('pointerdown', button(shell, 'down').element, 1);
    touch('touchstart', button(shell, 'down').element, 7);
    pointer('pointerdown', button(shell, 'up').element, 2);
    touch('touchstart', button(shell, 'up').element, 8);
    touch('touchend', button(shell, 'down').element, 7);
    await nextTick();
    expect(button(shell, 'down').attributes('aria-pressed')).toBe('false');
    expect(button(shell, 'up').attributes('aria-pressed')).toBe('true');
    touch('touchcancel', button(shell, 'up').element, 8);
    await nextTick();
    expect(button(shell, 'up').attributes('aria-pressed')).toBe('false');
  });

  it('lets go when the touch is cancelled, the page loses focus, or the button leaves the page', async () => {
    const shell = await joined(1);
    pointer('pointerdown', button(shell, 'up').element);
    pointer('pointercancel', button(shell, 'up').element);
    await step();
    expect(await step()).toBeNull();

    pointer('pointerdown', button(shell, 'up').element);
    window.dispatchEvent(new Event('blur'));
    await step();
    expect(await step()).toBeNull();

    pointer('pointerdown', button(shell, 'up').element);
    socket().receive({ type: 'status', status: { paused: true, stepsPerSecond: 20 } });
    await frame();
    expect(shell.find('[data-bs-control]').exists()).toBe(false);
    expect(board(shell).attributes('data-held')).toBe('');
    expect(shell.get('[data-testid="bs-realtime-status"]').text()).toBe('The game is paused.');
  });

  it('offers a watcher no controls and says they are watching', async () => {
    const shell = await joined(null);
    expect(shell.find('[data-bs-control]').exists()).toBe(false);
    expect(shell.get('[data-testid="bs-realtime-status"]').text()).toBe('You are watching.');
  });

  it.each([
    [{ winners: [1] }, 'Game over. Seat 1 wins.'],
    [{ winners: [1, 2] }, 'Game over. Seat 1 and Seat 2 win.'],
    [{ winners: [] }, 'Game over. Nobody wins.'],
    [{ draw: true as const }, 'Game over. It is a draw.'],
  ])('says in text who won once the game ends as %j, and offers no more controls', async (end, said) => {
    const ends = { ...shove, outcome: (state: ShoveState) => (state.pawns[0].x > 0 ? end : null) };
    const shell = await joined(1, { props: { game: ends } });
    pointer('pointerdown', button(shell, 'right').element);
    await step({ 1: { move: 'right' } });
    expect(shell.get('[data-testid="bs-realtime-status"]').text()).toBe(said);
    expect(shell.find('[data-bs-control]').exists()).toBe(false);
    expect(board(shell).attributes('data-held')).toBe('');
    expect(await step()).toBeNull();
  });

  it('says in text why the game stopped', async () => {
    const shell = await joined(1);
    socket().receive({ type: 'refused', reason: 'This match is full.' });
    await frame();
    expect(shell.get('[role="alert"]').text()).toBe('The game stopped: This match is full.');
    expect(shell.find('[data-bs-control]').exists()).toBe(false);
  });
});

describe('RealtimeShell draws the game\'s touch controls only while the viewer may act (#1992)', () => {
  const touch = { 'touch-controls': () => [h('div', { class: 'touch-pad' })] };
  const drawn = (shell: VueWrapper) => shell.get('.touch-pad').isVisible();

  it('takes them away while paused or reconnecting, and brings them back when play resumes', async () => {
    const shell = await joined(1, { slots: touch });
    expect(drawn(shell)).toBe(true);
    socket().receive({ type: 'status', status: { paused: true, stepsPerSecond: 20 } });
    await frame();
    expect(drawn(shell)).toBe(false);
    socket().receive({ type: 'status', status: { paused: false, stepsPerSecond: 20 } });
    await frame();
    expect(drawn(shell)).toBe(true);
    socket().close();
    await frame();
    expect(shell.get('[data-testid="bs-realtime-status"]').text()).toBe('Lost the game. Reconnecting...');
    expect(drawn(shell)).toBe(false);
  });

  it('draws none for a watcher', async () => {
    expect(drawn(await joined(null, { slots: touch }))).toBe(false);
  });

  it('takes them away once the game is over', async () => {
    const ends = { ...shove, outcome: (state: ShoveState) => (state.pawns[0].x > 0 ? { winners: [1] } : null) };
    const shell = await joined(1, { props: { game: ends }, slots: touch });
    await step({ 1: { move: 'right' } });
    expect(drawn(shell)).toBe(false);
  });

  it('takes them away once the game stops', async () => {
    const shell = await joined(1, { slots: touch });
    socket().receive({ type: 'refused', reason: 'This match is full.' });
    await frame();
    expect(drawn(shell)).toBe(false);
  });

  const Mirrored = markRaw(defineComponent({
    setup() {
      useHandedness();
      return () => h('div', { class: 'touch-pad' });
    },
  }));
  const offersHand = async (shell: VueWrapper) => {
    await shell.get('.menubtn').trigger('click');
    return document.body.querySelector('[role="menu"]')!.textContent!.includes('Left-handed');
  };

  it('still offers the hand a player steers with while paused, when that is when they would change it', async () => {
    const shell = await joined(1, { slots: { 'touch-controls': () => [h(Mirrored)] } });
    socket().receive({ type: 'status', status: { paused: true, stepsPerSecond: 20 } });
    await frame();
    expect(drawn(shell)).toBe(false);
    expect(await offersHand(shell)).toBe(true);
  });

  it('offers the hand to a player who joins a match that is already paused', async () => {
    const shell = await joined(1, { status: { paused: true, stepsPerSecond: 20 }, slots: { 'touch-controls': () => [h(Mirrored)] } });
    expect(drawn(shell)).toBe(false);
    expect(await offersHand(shell)).toBe(true);
  });
});

describe('RealtimeShell takes the shared shell options (#1933)', () => {
  type SeatSlot = { player: { seat: number }; playerSeat: number | null; current: ShoveState };
  const at = ({ player, current }: SeatSlot) => `${player.seat}@${current.pawns[player.seat - 1].x}`;
  const seatSlots = {
    'player-strip-extra': (props: SeatSlot) => h('span', { class: 'strip-score' }, at(props)),
    'player-stats': (props: SeatSlot) => h('span', { class: 'card-score' }, at(props)),
    'player-token-extra': (props: SeatSlot) => h('span', { class: 'token-extra' }, `viewer ${props.playerSeat}`),
  } as unknown as Record<string, Slot>;
  const texts = (shell: VueWrapper, selector: string) => shell.findAll(selector).map((found) => found.text());
  const tokenColors = (shell: VueWrapper, selector: string) =>
    shell.findAll(selector).map((token) => (token.element as HTMLElement).style.getPropertyValue('--tc'));

  it('shows a game\'s per-seat content in the open cards and the phone strip, and redraws it after a relay step', async () => {
    const shell = await joined(1, { slots: seatSlots });
    expect(texts(shell, '.side-scroll .card-score')).toEqual(['1@0', '2@2']);
    expect(texts(shell, '.mobile-strip .strip-score')).toEqual(['1@0', '2@2']);
    expect(texts(shell, '.side-scroll .token-extra')).toEqual(['viewer 1', 'viewer 1']);
    await step({ 1: { move: 'right' } });
    expect(texts(shell, '.side-scroll .card-score')).toEqual(['1@1', '2@2']);
    expect(texts(shell, '.mobile-strip .strip-score')).toEqual(['1@1', '2@2']);
  });

  it('starts the sidebar collapsed to its rail when asked, shows the strip content there, and lets the player open it', async () => {
    const shell = await joined(1, { props: { sidebarStartsCollapsed: true }, slots: seatSlots });
    const toggle = shell.get('.side-edge');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(texts(shell, '.side-scroll .strip-score')).toEqual(['1@0', '2@2']);
    await step({ 1: { move: 'right' } });
    expect(texts(shell, '.side-scroll .strip-score')).toEqual(['1@1', '2@2']);
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(texts(shell, '.side-scroll .card-score')).toEqual(['1@1', '2@2']);
  });

  it('hands the phone strip layout a game asks for to the shell, so six scored seats can fit (#1965)', async () => {
    const shell = await joined(1, { props: { phoneStripExtra: 'below' }, slots: seatSlots });
    expect(shell.findComponent(PlayShell).props('phoneStripExtra')).toBe('below');
  });

  it('leaves the strip as it is when the game gives it nothing', async () => {
    const shell = await joined(1, { props: { sidebarStartsCollapsed: true } });
    expect(shell.find('.side-scroll .strip-score').exists()).toBe(false);
    expect(shell.find('[data-testid="bs-seats"]').exists()).toBe(true);
  });

  it('colours each seat from the default palette, on its rows and the action-bar token', async () => {
    const shell = await joined(2);
    expect(tokenColors(shell, '.side-scroll .tok')).toEqual([DEFAULT_COLOR_PALETTE[0], DEFAULT_COLOR_PALETTE[1]]);
    expect(tokenColors(shell, '[data-testid="bs-actionbar"] .turn-token')).toEqual([DEFAULT_COLOR_PALETTE[1]]);
  });

  it('colours each seat with the colours the game draws its board in', async () => {
    const shell = await joined(1, { props: { seatColors: ['#111111', '#222222', '#333333', '#444444'] } });
    expect(tokenColors(shell, '.side-scroll .tok')).toEqual(['#111111', '#222222']);
    expect(tokenColors(shell, '[data-testid="bs-actionbar"] .turn-token')).toEqual(['#111111']);
  });

  it('stops before joining, saying why, when the seat colours leave a seat the game allows without one', async () => {
    const opened = FakeSocket.opened.length;
    const shell = mount(RealtimeShell, {
      props: { game: shove, displayName: 'Shove', controls: CONTROLS, input, board: Board, seatColors: ['#111111', '#222222'] },
      attachTo: document.body,
    });
    shells.push(shell);
    expect(FakeSocket.opened.length).toBe(opened);
    await nextTick();
    expect(shell.get('[role="alert"]').text()).toBe(
      'The game stopped: seatColors has 2 colours, but this game seats up to 4 players. Give RealtimeShell one colour for every seat.',
    );
  });

  it('marks seat cards with their colour and orders seats by an explicit list', async () => {
    const shell = await joined(1, { props: { playerColorMarks: ['stripe'], playerOrder: [2, 1] } });
    expect(shell.findAll('.side-scroll .player-card').map((card) => card.attributes('data-seat'))).toEqual(['2', '1']);
    expect(shell.findAll('.side-scroll .player-card.color-stripe')).toHaveLength(2);
  });

  it('keeps no log, so the drawer and the phone toggle name only the players', async () => {
    const shell = await joined(1);
    expect(shell.find('.sidebar-history').exists()).toBe(false);
    expect(shell.get('[data-testid="bs-seats"]').attributes('aria-label')).toBe('Players');
    const toggle = shell.get('.mobile-strip__toggle');
    expect(toggle.attributes('aria-label')).toBe('Open menu, players');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-label')).toBe('Close menu');
  });

  it('hides the chrome while the board asks with useHideChrome', async () => {
    const hidden = ref(false);
    const Hiding = markRaw(defineComponent({
      setup: () => {
        useHideChrome(() => hidden.value);
        return () => h('div', { class: 'board' });
      },
    }));
    const shell = await joined(1, { props: { board: Hiding } });
    const chrome = () => shell.get('.game-shell__game').classes();
    expect(chrome()).not.toContain('chrome-hidden');
    hidden.value = true;
    await nextTick();
    expect(chrome()).toContain('chrome-hidden');
  });

  it('lists the board\'s own commands and the game\'s preferences in the controls menu', async () => {
    const ran = vi.fn();
    const Commanding = markRaw(defineComponent({
      setup: () => {
        useMenuCommands(() => [{ label: 'Swap sides', run: ran }]);
        return () => h('div', { class: 'board' });
      },
    }));
    const preferences = definePlayerPreferences('shove-1933', { trails: { label: 'Show trails', default: true } });
    const shell = await joined(1, { props: { board: Commanding, preferences } });
    await shell.get('.menubtn').trigger('click');
    const menu = document.body.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain('Show trails');
    expect(menu.textContent).not.toContain('Undo last action');
    const command = [...menu.querySelectorAll('button')].find((item) => item.textContent?.includes('Swap sides'))!;
    command.click();
    expect(ran).toHaveBeenCalledOnce();
  });

  it('starts the Action Panel OFF for a player who never turned it ON, and Actions turns it ON (#2086)', async () => {
    localStorage.clear();
    const shell = await joined(1);
    expect(shell.find('#bs-actionbar').exists()).toBe(false);
    await shell.get('.side-footer [aria-controls="bs-actionbar"]').trigger('click');
    expect(shell.find('#bs-actionbar').exists()).toBe(true);
  });

  it('offers the hand a player steers with when the touch controls follow it, and swaps them at once (#1951)', async () => {
    const Mirrored = markRaw(defineComponent({
      setup() {
        const hand = useHandedness();
        return () => h('div', { class: 'mirrored', 'data-hand': hand.value });
      },
    }));
    const shell = await joined(1, { slots: { 'touch-controls': () => [h(Mirrored)] } });
    try {
      await shell.get('.menubtn').trigger('click');
      const choice = (label: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent?.trim() === label)!;
      expect(choice('Right-handed').getAttribute('aria-checked')).toBe('true');
      choice('Left-handed').click();
      await nextTick();
      expect(shell.get('.mirrored').attributes('data-hand')).toBe('left');
      expect(choice('Left-handed').getAttribute('aria-checked')).toBe('true');
      handedness.set('right');
      await nextTick();
      expect(shell.get('.mirrored').attributes('data-hand')).toBe('right');
      expect(choice('Right-handed').getAttribute('aria-checked')).toBe('true');
    } finally {
      handedness.set('right');
    }
  });

  it('offers no handedness when no touch control follows it (#1951)', async () => {
    const shell = await joined(1, { slots: { 'touch-controls': () => [h('div', { class: 'fixed-controls' })] } });
    await shell.get('.menubtn').trigger('click');
    expect(document.body.querySelector('[role="menu"]')!.textContent).not.toContain('Left-handed');
  });

  it('gives a game\'s own action panel the controls and the one input state', async () => {
    const shell = await joined(1, {
      slots: {
        'action-panel': ((props: { controls: readonly RealtimeControl[]; held: readonly string[]; hold: (holder: string, control: string | null) => void }) =>
          h('button', {
            class: 'own-panel',
            'data-held': props.held.join(','),
            onPointerdown: () => props.hold('own', 'up'),
          }, props.controls.map((control) => control.label).join(' '))) as unknown as Slot,
      },
    });
    expect(shell.find('[data-bs-control]').exists()).toBe(false);
    expect(shell.get('.own-panel').text()).toBe('Up Down Left Right Push');
    pointer('pointerdown', shell.get('.own-panel').element);
    await nextTick();
    expect(shell.get('.own-panel').attributes('data-held')).toBe('up');
    expect(board(shell).attributes('data-held')).toBe('up');
    expect(await step()).toEqual({ move: 'up' });
  });

  it('puts the game\'s touch controls outside the board, holding through the one input state the panel shows (#1936)', async () => {
    const shell = await joined(1, {
      slots: {
        'touch-controls': ((props: { held: readonly string[]; hold: (holder: string, control: string | null) => void }) =>
          h('div', {
            class: 'own-touch',
            'data-held': props.held.join(','),
            onPointerdown: () => props.hold('touch', 'push'),
          })) as unknown as Slot,
      },
    });
    expect(shell.get('[data-testid="bs-board"]').find('.own-touch').exists()).toBe(false);
    pointer('pointerdown', shell.get('.own-touch').element);
    await nextTick();
    expect(shell.get('.own-touch').attributes('data-held')).toBe('push');
    expect(button(shell, 'push').attributes('aria-pressed')).toBe('true');
    expect(await step()).toEqual({ push: true });
  });

  it('sends both directions of a quick diagonal tap on a touch D-pad, and lights both arms of a diagonal held by keys (#1944)', async () => {
    const sampled: (readonly string[])[] = [];
    const shell = await joined(1, {
      props: { input: (active: readonly string[]) => (sampled.push(active), input(active)) },
      slots: { 'touch-controls': ((props: TouchSlot) => h(DiagonalPad, props)) as unknown as Slot },
    });
    const pad = shell.get('.bs-touch-dpad').element as HTMLElement;
    pad.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    pad.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, button: 0, pointerType: 'touch', clientX: 90, clientY: 10 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 1, button: 0, pointerType: 'touch', clientX: 90, clientY: 10 }));
    await step();
    expect(sampled.at(-1)).toEqual(['right', 'up']);
    await step();
    expect(sampled.at(-1)).toEqual([]);

    key('keydown', document.body, 'ArrowDown');
    key('keydown', document.body, 'ArrowLeft');
    await nextTick();
    const lit = [...pad.querySelectorAll<SVGPathElement>('path')]
      .filter((arm) => arm.style.fill.includes('--bs-dpad-held')).map((arm) => arm.dataset.direction);
    expect(lit).toEqual(['down', 'left']);
  });

  it('gives #sidebar-extra the current state and the seats', async () => {
    const shell = await joined(1, {
      slots: {
        'sidebar-extra': ((props: { current: ShoveState; players: Array<{ name: string }> }) =>
          h('p', { class: 'sidebar-extra' }, `${props.players.map((player) => player.name).join('/')} ${props.current.pawns.length}`)) as unknown as Slot,
      },
    });
    expect(shell.get('.sidebar-extra').text()).toBe('Seat 1/Seat 2 2');
  });
});

describe('RealtimeShell names the seats bots play (#1995)', () => {
  const withBots = { game: { ...shove, botInput: () => ({ move: 'down' as const }) } };
  const names = (shell: VueWrapper) => shell.findAll('.side-scroll .player-card .player-name').map((name) => name.text());

  it('names a bot\'s seat as a bot in the player list, and drops the name once the seat is handed back', async () => {
    const shell = await joined(1, { props: withBots });
    await step({}, [2]);
    expect(names(shell)).toEqual(['Seat 1', 'Seat 2 (bot)']);
    await step();
    expect(names(shell)).toEqual(['Seat 1', 'Seat 2']);
  });

  it('offers the viewer no controls and sends no input while a bot plays their seat, and says so', async () => {
    const shell = await joined(1, { props: withBots });
    pointer('pointerdown', button(shell, 'down').element);
    expect(await step({}, [1])).toBeNull();
    expect(shell.find('[data-bs-control]').exists()).toBe(false);
    expect(shell.get('[data-testid="bs-realtime-status"]').text()).toBe('A bot plays your seat.');
    await step();
    pointer('pointerdown', button(shell, 'down').element);
    expect(await step()).toEqual({ move: 'down' });
  });
});

describe('RealtimeShell under a host: its names (#2012) and its bar (#2085)', () => {
  const host = {
    postMessage: (message: { type: string; requestId: string }) => {
      posted.push(message);
      if (message.type === 'relay-request') requests.push(message.requestId);
    },
  };
  let requests: string[] = [];
  let posted: unknown[] = [];
  beforeEach(() => {
    requests = [];
    posted = [];
    vi.stubGlobal('location', { href: `https://games.example/g/index.html?${REALTIME_HOST_PARAM}` });
    Object.defineProperty(window, 'parent', { value: host, configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(window, 'parent', { value: window, configurable: true });
  });

  async function hosted(names: readonly (string | null)[], props: Record<string, unknown> = {}) {
    const shell = mount(RealtimeShell, { props: { game: shove, displayName: 'Shove', controls: CONTROLS, input, board: Board, ...props }, attachTo: document.body });
    shells.push(shell);
    const answer = { source: REALTIME_BRIDGE_SOURCE, type: 'relay-address', requestId: requests.at(-1), url: 'wss://relay.example/t-1', names };
    window.dispatchEvent(Object.assign(new Event('message'), { data: answer, source: host }));
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1));
    stepIndex = 0;
    socket().open();
    socket().receive({ type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat: 1, base: { from: 'setup' }, steps: [], status: { paused: false, stepsPerSecond: 20 } });
    await frame();
    return shell;
  }
  const names = (shell: VueWrapper) => shell.findAll('.side-scroll .player-card .player-name').map((name) => name.text());

  it('lists the players by name, marking a bot\'s seat, and "Seat N" for a seat the host leaves unnamed', async () => {
    const shell = await hosted(['Ada', null], { game: { ...shove, botInput: () => ({ move: 'down' as const }) } });
    expect(names(shell)).toEqual(['Ada', 'Seat 2']);
    await step({}, [1]);
    expect(names(shell)).toEqual(['Ada (bot)', 'Seat 2']);
  });

  it.each([
    [[1], 'Game over. Ada wins.'],
    [[1, 2], 'Game over. Ada and Grace win.'],
  ])('names the winners %j once the game ends', async (winners, said) => {
    const shell = await hosted(['Ada', 'Grace'], { game: { ...shove, outcome: () => ({ winners }) } });
    expect(shell.get('[data-testid="bs-realtime-status"]').text()).toBe(said);
  });

  it('says the connection the host reports beside the game\'s own status, where a screen reader hears it with the phone menu open (#2146)', async () => {
    const viewport = fakeViewport({ width: 390, height: 844 });
    try {
      const shell = await hosted(['Ada', 'Grace']);
      const fromHost = (data: Record<string, unknown>) => window.dispatchEvent(Object.assign(new Event('message'), { data: { source: REALTIME_BRIDGE_SOURCE, ...data }, source: host }));
      await shell.get('[data-testid="bs-menu-toggle"]').trigger('click');
      fromHost({ type: 'host_chrome', items: [], connection: 'slow' });
      socket().close();
      await frame();
      const connection = shell.get('[data-testid="bs-realtime-connection"]');
      expect(connection.text()).toBe('Your connection is slow.');
      expect(connection.element.closest('[inert]')).toBeNull();
      expect(shell.get('[data-testid="bs-realtime-status"]').text()).toBe('Lost the game. Reconnecting...');
    } finally {
      viewport.restore();
    }
  });

  it('draws the host\'s bar, sends the item picked back, and keeps the top strip clear of the host\'s notch (#2085)', async () => {
    const shell = await hosted(['Ada', 'Grace']);
    expect(posted).toContainEqual({ source: REALTIME_BRIDGE_SOURCE, type: 'realtime_ready', version: REALTIME_PROTOCOL_VERSION, hostBar: true });
    const fromHost = (data: Record<string, unknown>) => window.dispatchEvent(Object.assign(new Event('message'), { data: { source: REALTIME_BRIDGE_SOURCE, ...data }, source: host }));

    fromHost({ type: 'host_chrome', items: ['home', 'leave'] });
    fromHost({ type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 });
    fromHost({ type: 'realtime_theme', scheme: 'dark' });
    await nextTick();
    await shell.get('.side-footer [aria-label="Leave table"]').trigger('click');

    expect(posted).toContainEqual({ source: REALTIME_BRIDGE_SOURCE, type: 'host_action', version: REALTIME_PROTOCOL_VERSION, action: 'leave' });
    expect(document.documentElement.style.getPropertyValue('--bsg-safe-top')).toBe('47px');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    for (const side of ['top', 'right', 'bottom', 'left']) document.documentElement.style.removeProperty(`--bsg-safe-${side}`);
    document.documentElement.removeAttribute('data-theme');
  });
});

describe('RealtimeShell marks a seat the game says is out (#1960)', () => {
  // A pawn below the top row has fallen, the way a game works out who is out from its latest state.
  const seatOut = (seat: number, current: ShoveState) => (current.pawns[seat - 1].y > 0 ? 'Fell' : null);
  const crossed = (shell: VueWrapper, seats: string) =>
    shell.findAll(seats).map((seat) => seat.find('.out-cross').exists());

  it('crosses the seat in the open cards, the rail and the phone strip, and clears it when the seat is back', async () => {
    const shell = await joined(1, { props: { seatOut } });
    expect(crossed(shell, '.side-scroll .player-card')).toEqual([false, false]);

    await step({ 1: { move: 'down' } });
    expect(crossed(shell, '.side-scroll .player-card')).toEqual([true, false]);
    expect(shell.findAll('.side-scroll .player-card .out-label').map((label) => label.text())).toEqual(['Fell']);
    expect(crossed(shell, '.mobile-strip .pt')).toEqual([true, false]);
    await shell.get('.side-edge').trigger('click');
    expect(crossed(shell, '.side-scroll .pt')).toEqual([true, false]);

    await step({ 1: { move: 'up' } });
    expect(crossed(shell, '.side-scroll .pt')).toEqual([false, false]);
    expect(crossed(shell, '.mobile-strip .pt')).toEqual([false, false]);
  });

  it('crosses the viewer\'s own token in the action bar while their seat is out', async () => {
    const shell = await joined(1, { props: { seatOut } });
    expect(shell.find('[data-testid="bs-actionbar"] .turn-token .out-cross').exists()).toBe(false);
    await step({ 1: { move: 'down' } });
    expect(shell.find('[data-testid="bs-actionbar"] .turn-token .out-cross').exists()).toBe(true);
  });

  it.each([['no seatOut', undefined], ['a seatOut whose labels hold', seatOut]])(
    'keeps the same seats across a step that changes no label, with %s, so the panel does not redraw each step',
    async (_, out) => {
      const seen: unknown[] = [];
      const shell = await joined(1, {
        props: out === undefined ? {} : { seatOut: out },
        slots: { 'sidebar-extra': ((props: { players: unknown }) => { seen.push(props.players); return null; }) as unknown as Slot },
      });
      await step({ 1: { move: 'right' } });
      expect(shell.find('.out-cross').exists()).toBe(false);
      expect(new Set(seen).size).toBe(1);
    },
  );
});
