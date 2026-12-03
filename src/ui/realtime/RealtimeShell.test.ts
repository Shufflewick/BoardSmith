// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, markRaw, nextTick, type PropType } from 'vue';
import RealtimeShell from './RealtimeShell.vue';
import type { RealtimeControl } from './controls.js';
import { FakeSocket } from '../../realtime/fake-browser.test-helper.js';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';
import { INPUT_DELAY_STEPS, REALTIME_PROTOCOL_VERSION } from '../../realtime/protocol.js';
import type { RealtimeView } from '../../realtime/index.js';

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

async function joined(seat: number | null, status = { paused: false, stepsPerSecond: 20 }) {
  const shell = mount(RealtimeShell, {
    props: { game: shove, displayName: 'Shove', controls: CONTROLS, input, board: Board },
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
async function step(inputs: Record<number, ShoveInput> = {}): Promise<ShoveInput | null> {
  const before = socket().sent.length;
  socket().receive({ type: 'step', index: stepIndex, step: { inputs, reveal: 0 } });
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

  it('says in text why the game stopped', async () => {
    const shell = await joined(1);
    socket().receive({ type: 'refused', reason: 'This match is full.' });
    await frame();
    expect(shell.get('[role="alert"]').text()).toBe('The game stopped: This match is full.');
    expect(shell.find('[data-bs-control]').exists()).toBe(false);
  });
});
