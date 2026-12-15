import { escapeHtml, type GeneratedFile } from './project-scaffold.js';
import { TABLE_UI_ENTRY } from './game-project.js';
import { SMOKE_SPEC_PATH } from '../../testing/browser-smoke-verdict.js';

function generateRulesIndexTs(): string {
  return `import type { RealtimeGame } from 'boardsmith/realtime';

export const BOARD_SIZE = 8;

const DIRECTIONS = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } } as const;

export type Direction = keyof typeof DIRECTIONS;

/** One seat's input for one step: a direction held, the paint button pressed, both or neither. */
export type PaintInput = { readonly move?: Direction; readonly paint?: boolean };

export interface Cell {
  readonly x: number;
  readonly y: number;
}

export interface PaintState {
  /** Each seat's pawn, seat 1 first. */
  readonly pawns: readonly Cell[];
  /** The seat that painted each cell last, row by row from the top left, or 0 where nobody has. */
  readonly cells: readonly number[];
}

const START: readonly Cell[] = [
  { x: 0, y: 0 },
  { x: BOARD_SIZE - 1, y: BOARD_SIZE - 1 },
  { x: BOARD_SIZE - 1, y: 0 },
  { x: 0, y: BOARD_SIZE - 1 },
];

export const cellIndex = ({ x, y }: Cell): number => y * BOARD_SIZE + x;

const onBoard = ({ x, y }: Cell) => x >= 0 && x < BOARD_SIZE && y >= 0 && y < BOARD_SIZE;

// Inputs arrive from players' browsers, so anything but a known direction or a true paint is ignored.
function heldInput(input: unknown): { move: Cell | null; paint: boolean } {
  if (typeof input !== 'object' || input === null) return { move: null, paint: false };
  const { move, paint } = input as { move?: unknown; paint?: unknown };
  const known = typeof move === 'string' && Object.hasOwn(DIRECTIONS, move);
  return { move: known ? DIRECTIONS[move as Direction] : null, paint: paint === true };
}

/** How many cells each seat has painted, seat 1 first. */
export function scores(state: PaintState): number[] {
  return state.pawns.map((_, index) => state.cells.filter((painter) => painter === index + 1).length);
}

export const realtimeGame: RealtimeGame<PaintState, PaintInput> = {
  seats: { min: 2, max: 4 },

  setup: ({ seats }) => ({
    pawns: START.slice(0, seats),
    cells: Array.from({ length: BOARD_SIZE * BOARD_SIZE }, () => 0),
  }),

  // Seats act in seat order, so two pawns heading for one free cell always settle the same way.
  step: (state, { inputs }) => {
    const pawns = [...state.pawns];
    const cells = [...state.cells];
    pawns.forEach((pawn, index) => {
      const { move, paint } = heldInput(inputs.get(index + 1));
      const target = move === null ? pawn : { x: pawn.x + move.x, y: pawn.y + move.y };
      const free = onBoard(target) && !pawns.some((other) => other.x === target.x && other.y === target.y);
      if (free) pawns[index] = target;
      if (paint) cells[cellIndex(pawns[index])] = index + 1;
    });
    return { pawns, cells };
  },

  // The match ends once every cell is painted, won by the seats that painted the most, so tied seats share the win.
  outcome: (state) => {
    if (state.cells.includes(0)) return null;
    const painted = scores(state);
    const best = Math.max(...painted);
    return { winners: painted.flatMap((score, index) => (score === best ? [index + 1] : [])) };
  },
};
`;
}

function generateIndexHtml(displayName: string): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${escapeHtml(displayName)}</title>
    <link rel="icon" href="data:," />
    <style>
      * { margin: 0; box-sizing: border-box; }
      html, body { height: 100%; }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/ui/main.ts"></script>
  </body>
</html>
`;
}

function generateMainTs(displayName: string): string {
  return `import { createApp, h } from 'vue';
import { RealtimeShell, type RealtimeBoardProps } from 'boardsmith/ui';
import { realtimeGame, type PaintState } from '../rules/index.js';
import { CONTROLS, paintInput } from './controls.js';
import PaintBoard from './PaintBoard.vue';
import TouchControls from './TouchControls.vue';

// RealtimeShell joins the match, draws PaintBoard every frame, puts CONTROLS in the Action Panel and on their keys, and
// keeps TouchControls usable over the board.
createApp(() =>
  h(
    RealtimeShell,
    { game: realtimeGame, displayName: ${JSON.stringify(displayName)}, controls: CONTROLS, input: paintInput, board: PaintBoard },
    { 'touch-controls': ({ held, hold }: Pick<RealtimeBoardProps<PaintState>, 'held' | 'hold'>) => h(TouchControls, { held, hold }) },
  ),
).mount('#app');
`;
}

function generateControlsTs(): string {
  return `import type { RealtimeControl } from 'boardsmith/ui';
import type { Direction, PaintInput } from '../rules/index.js';

// Keys are KeyboardEvent.code names, the physical key, so Shift and Caps Lock never change which key is which.
export const CONTROLS: readonly RealtimeControl[] = [
  { name: 'up', label: 'Up', keys: ['ArrowUp', 'KeyW'] },
  { name: 'down', label: 'Down', keys: ['ArrowDown', 'KeyS'] },
  { name: 'left', label: 'Left', keys: ['ArrowLeft', 'KeyA'] },
  { name: 'right', label: 'Right', keys: ['ArrowRight', 'KeyD'] },
  { name: 'paint', label: 'Paint', keys: ['Space'] },
];

const DIRECTIONS: readonly Direction[] = ['up', 'down', 'left', 'right'];
const isDirection = (name: string): name is Direction => DIRECTIONS.some((direction) => direction === name);

/** The direction the page holds: the most recently pressed one, or null. */
export const heldDirection = (active: readonly string[]): Direction | null => active.find(isDirection) ?? null;

/** One step's input from the controls held now or pressed since the last step, the most recently pressed first. */
export function paintInput(active: readonly string[]): PaintInput | null {
  const move = heldDirection(active);
  const paint = active.includes('paint');
  if (move === null && !paint) return null;
  return { ...(move === null ? {} : { move }), ...(paint ? { paint } : {}) };
}
`;
}

function generatePaintBoardVue(): string {
  return `<script setup lang="ts">
import { computed } from 'vue';
import type { RealtimeView } from 'boardsmith/realtime';
import { BOARD_SIZE, cellIndex, scores, type PaintState } from '../rules/index.js';

const props = defineProps<{
  view: RealtimeView<PaintState>;
  /** The controls held now, the most recently pressed first. */
  held: readonly string[];
  hold(holder: string, control: string | null): void;
}>();

const cells = computed(() => {
  const pawns = new Map(props.view.current.pawns.map((pawn, index) => [cellIndex(pawn), index + 1]));
  return props.view.current.cells.map((painter, index) => ({ painter, pawn: pawns.get(index) ?? 0 }));
});
const painted = computed(() => scores(props.view.current).map((score, index) => \`\${props.view.names[index]}: \${score}\`).join(', '));
</script>

<template>
  <div class="paint">
    <p>Cells painted: {{ painted }}.</p>
    <div class="board" :style="{ '--size': BOARD_SIZE }" aria-hidden="true">
      <div
        v-for="(cell, index) in cells"
        :key="index"
        class="cell"
        :class="{ pawn: cell.pawn > 0 }"
        :data-seat="cell.pawn || undefined"
        :style="cell.painter > 0 ? { background: \`var(--bsg-seat-\${cell.painter})\` } : undefined"
      >{{ cell.painter > 0 && cell.pawn === 0 ? cell.painter : '' }}</div>
    </div>
  </div>
</template>

<style scoped>
.paint {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 16px;
}
.board {
  display: grid;
  grid-template: repeat(var(--size), 1fr) / repeat(var(--size), 1fr);
  gap: 2px;
  width: min(480px, calc(100cqw - 32px));
  aspect-ratio: 1;
}
.cell {
  display: grid;
  place-items: center;
  background: var(--bsg-surface-3);
  border-radius: 3px;
  font-weight: 700;
  color: var(--bsg-bg);
}
.cell.pawn::before {
  content: attr(data-seat);
  display: grid;
  place-items: center;
  width: 70%;
  aspect-ratio: 1;
  border-radius: 50%;
  background: var(--bsg-ink);
  color: var(--bsg-bg);
}
</style>
`;
}

function generateTouchControlsVue(): string {
  return `<script setup lang="ts">
import { onMounted, onUnmounted, ref, watchEffect } from 'vue';
import { createTouchActionButton, createTouchDpad } from 'boardsmith/client';
import { useHandedness } from 'boardsmith/ui';
import { heldDirection } from './controls.js';

const props = defineProps<{
  /** The controls held now, the most recently pressed first. */
  held: readonly string[];
  hold(holder: string, control: string | null): void;
}>();

// The touch controls hold through the same input state as the keys and the Action Panel, and show what it holds.
const dpad = createTouchDpad({ onChange: (direction) => props.hold('touch-dpad', direction) });
const paintButton = createTouchActionButton({ label: 'Paint', onChange: (pressed) => props.hold('touch-paint', pressed ? 'paint' : null) });
watchEffect(() => {
  dpad.show(heldDirection(props.held));
  paintButton.show(props.held.includes('paint'));
});
const touch = ref<HTMLElement | null>(null);
// Placing the controls by useHandedness also makes RealtimeShell's controls menu offer the choice of hand.
const hand = useHandedness();
onMounted(() => touch.value?.append(dpad.element, paintButton.element));
onUnmounted(() => {
  dpad.destroy();
  paintButton.destroy();
});
</script>

<template>
  <div ref="touch" class="touch" :class="{ 'left-handed': hand === 'left' }"></div>
</template>

<style scoped>
.touch {
  display: none;
  box-sizing: border-box;
  max-width: 512px;
  margin: 0 auto;
  padding: 0 16px;
  justify-content: space-between;
  align-items: center;
  --bs-dpad-fill: var(--bsg-surface);
  --bs-dpad-held: var(--bsg-accent);
  --bs-dpad-stroke: var(--bsg-ink-3);
  --bs-action-fill: var(--bsg-surface);
  --bs-action-held: var(--bsg-accent);
  --bs-action-stroke: var(--bsg-ink-3);
  --bs-action-text: var(--bsg-ink);
}
.touch.left-handed { flex-direction: row-reverse; }
@media (pointer: coarse) {
  .touch { display: flex; }
}
</style>
`;
}

function generateTestTs(): string {
  return `import { describe, expect, it } from 'vitest';
import { playRealtime } from 'boardsmith/realtime';
import type { StepRecord } from 'boardsmith/realtime/protocol';
import { BOARD_SIZE, realtimeGame, scores, type PaintInput } from '../src/rules/index.js';

const seed = 'test';

// One step of an input log: each seat's input, and the relay's number for the step.
const step = (inputs: StepRecord<PaintInput>['inputs']): StepRecord<PaintInput> => ({ inputs, reveal: 0 });

// Seat 1 holding one input for a number of steps.
const held = (input: PaintInput, steps: number) => Array.from({ length: steps }, () => step({ 1: input }));

const play = (steps: StepRecord<PaintInput>[], seats = 2) => playRealtime(realtimeGame, { seed, seats, steps });

// A run of cells one seat painted.
const painted = (seat: number, cells: number) => Array.from({ length: cells }, () => seat);

describe('the real-time game', () => {
  it('starts each seat in its own corner of an unpainted 8 by 8 board', () => {
    const state = play([]);
    expect(state.cells).toHaveLength(64);
    expect(state.pawns).toEqual([{ x: 0, y: 0 }, { x: BOARD_SIZE - 1, y: BOARD_SIZE - 1 }]);
    expect(scores(state)).toEqual([0, 0]);
  });

  it('seats up to four, one in each corner, and no more', () => {
    expect(play([], 4).pawns).toEqual([
      { x: 0, y: 0 },
      { x: BOARD_SIZE - 1, y: BOARD_SIZE - 1 },
      { x: BOARD_SIZE - 1, y: 0 },
      { x: 0, y: BOARD_SIZE - 1 },
    ]);
    expect(() => play([], 5)).toThrow(/2 to 4/);
  });

  it('moves a pawn one cell a step in the direction held', () => {
    const state = play([...held({ move: 'down' }, 3), ...held({ move: 'right' }, 2), ...held({ move: 'up' }, 1), ...held({ move: 'left' }, 1)]);
    expect(state.pawns[0]).toEqual({ x: 1, y: 2 });
  });

  it('stops a pawn at the edge of the board', () => {
    expect(play(held({ move: 'right' }, BOARD_SIZE + 2)).pawns[0]).toEqual({ x: BOARD_SIZE - 1, y: 0 });
    expect(play(held({ move: 'down' }, BOARD_SIZE + 2)).pawns[0]).toEqual({ x: 0, y: BOARD_SIZE - 1 });
  });

  it('paints the cell under the pawn for its seat, the cells counted row by row from the top left', () => {
    const state = play([step({ 1: { paint: true } }), step({ 1: { move: 'down', paint: true } }), step({ 1: { move: 'right', paint: true }, 2: { paint: true } })]);
    expect(scores(state)).toEqual([3, 1]);
    expect(state.cells[BOARD_SIZE + 1]).toBe(1);
  });

  it('keeps a pawn out of a cell another pawn stands in', () => {
    const state = play([...held({ move: 'right' }, BOARD_SIZE), ...held({ move: 'down' }, BOARD_SIZE)]);
    expect(state.pawns[0]).toEqual({ x: BOARD_SIZE - 1, y: BOARD_SIZE - 2 });
  });

  it('ignores an input it does not know', () => {
    const state = play([step({ 1: { move: 'sideways' } as unknown as PaintInput, 2: 7 as unknown as PaintInput })]);
    expect(state).toEqual(play([]));
  });

  it('plays on while any cell is unpainted', () => {
    expect(realtimeGame.outcome(play([]))).toBeNull();
    expect(realtimeGame.outcome({ ...play([]), cells: [0, ...painted(1, 63)] })).toBeNull();
  });

  it('ends once every cell is painted, won by the seat that painted the most', () => {
    const pawns = play([], 3).pawns;
    expect(realtimeGame.outcome({ pawns, cells: [...painted(2, 30), ...painted(1, 20), ...painted(3, 14)] })).toEqual({ winners: [2] });
  });

  it('shares the win between the seats that tie for the most', () => {
    const pawns = play([], 3).pawns;
    expect(realtimeGame.outcome({ pawns, cells: [...painted(3, 30), ...painted(1, 30), ...painted(2, 4)] })).toEqual({ winners: [1, 3] });
  });
});
`;
}

function generateControlsTestTs(): string {
  return `import { describe, expect, it } from 'vitest';
import { paintInput } from '../src/ui/controls.js';

// The held controls arrive the most recently pressed first.
describe('the controls', () => {
  it('send no input while nothing is held', () => {
    expect(paintInput([])).toBeNull();
  });

  it('send the most recently pressed direction held', () => {
    expect(paintInput(['left', 'up'])).toEqual({ move: 'left' });
  });

  it('send a paint, alone or with a direction', () => {
    expect(paintInput(['paint'])).toEqual({ paint: true });
    expect(paintInput(['paint', 'down'])).toEqual({ move: 'down', paint: true });
  });
});
`;
}

function generateBoardTestTs(): string {
  return `// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { handedness } from 'boardsmith/client';
import type { RealtimeView } from 'boardsmith/realtime';
import { BOARD_SIZE, type PaintState } from '../src/rules/index.js';
import PaintBoard from '../src/ui/PaintBoard.vue';
import TouchControls from '../src/ui/TouchControls.vue';

const cells = Array.from({ length: BOARD_SIZE * BOARD_SIZE }, () => 0);
cells[0] = 1; // seat 1 painted the top left cell, then moved right
cells[1] = 2; // seat 2 painted the cell seat 1 now stands on
const state: PaintState = { pawns: [{ x: 1, y: 0 }, { x: BOARD_SIZE - 1, y: BOARD_SIZE - 1 }], cells };
const view: RealtimeView<PaintState> = { previous: state, current: state, alpha: 1, seat: 1, seats: 2, names: ['Ada', 'Seat 2'], bots: [], status: 'playing', stepsPerSecond: 10, outcome: null };

function board() {
  return mount(PaintBoard, { props: { view, held: [], hold: vi.fn() } });
}

// Attached to the page, as a touch control lets go of a touch once it leaves the page.
function touchControls(held: readonly string[] = []) {
  const hold = vi.fn();
  const wrapper = mount(TouchControls, { attachTo: document.body, props: { held, hold } });
  return { wrapper, hold };
}

// jsdom has no pointer capture and no layout, so the D-pad is given a size and a touch is dispatched by hand.
beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = () => {};
});

function touch(element: Element, pointerId: number, clientX = 0, clientY = 0): void {
  element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId, button: 0, clientX, clientY }));
}

function touchUpOnDpad(wrapper: ReturnType<typeof touchControls>['wrapper']): void {
  const dpad = wrapper.get<HTMLElement>('.bs-touch-dpad').element;
  dpad.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  touch(dpad, 1, 50, 10);
}

describe('PaintBoard', () => {
  it('says each player\\'s score as text, by name, seat 1 first', () => {
    expect(board().get('p').text()).toBe('Cells painted: Ada: 1, Seat 2: 1.');
  });

  it('draws each pawn with its seat, and each painted cell in its painter\\'s colour, with the seat as text where no pawn stands', () => {
    const drawn = board().findAll<HTMLElement>('.cell').map((cell) => ({
      pawn: cell.classes('pawn'),
      seat: cell.attributes('data-seat'),
      colour: cell.element.style.background,
      text: cell.text(),
    }));
    expect(drawn[0]).toEqual({ pawn: false, seat: undefined, colour: 'var(--bsg-seat-1)', text: '1' });
    expect(drawn[1]).toEqual({ pawn: true, seat: '1', colour: 'var(--bsg-seat-2)', text: '' });
    expect(drawn[2]).toEqual({ pawn: false, seat: undefined, colour: '', text: '' });
    expect(drawn[BOARD_SIZE * BOARD_SIZE - 1]).toEqual({ pawn: true, seat: '2', colour: '', text: '' });
  });
});

describe('TouchControls', () => {
  it('holds each touch control through hold', () => {
    const { wrapper, hold } = touchControls();
    try {
      touchUpOnDpad(wrapper);
      touch(wrapper.get('.bs-touch-action-button').element, 2);
      expect(hold.mock.calls).toEqual([['touch-dpad', 'up'], ['touch-paint', 'paint']]);
    } finally {
      wrapper.unmount();
    }
  });

  it('draws the touch controls as held whatever holds them, the keys and the Action Panel included', async () => {
    const { wrapper } = touchControls(['left', 'paint']);
    const litArms = () => wrapper.findAll<SVGElement>('.bs-touch-dpad [data-direction]').filter((arm) => arm.element.style.fill.includes('--bs-dpad-held')).map((arm) => arm.attributes('data-direction'));
    const paintLit = () => wrapper.get<HTMLElement>('.bs-touch-action-button').element.style.background.includes('--bs-action-held');
    try {
      expect(litArms()).toEqual(['left']);
      expect(paintLit()).toBe(true);
      await wrapper.setProps({ held: [] });
      expect(litArms()).toEqual([]);
      expect(paintLit()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it('lets go of the touch controls when it leaves the page', () => {
    const { wrapper, hold } = touchControls();
    try {
      touchUpOnDpad(wrapper);
      touch(wrapper.get('.bs-touch-action-button').element, 2);
      hold.mockClear();
    } finally {
      wrapper.unmount();
    }
    expect(hold.mock.calls).toEqual([['touch-dpad', null], ['touch-paint', null]]);
  });

  it('puts the touch controls on the side the player steers with', async () => {
    const { wrapper } = touchControls();
    try {
      expect(wrapper.get('.touch').classes('left-handed')).toBe(false);
      handedness.set('left');
      await nextTick();
      expect(wrapper.get('.touch').classes('left-handed')).toBe(true);
    } finally {
      handedness.set('right');
      wrapper.unmount();
    }
  });
});
`;
}

function generateSmokeSpecTs(): string {
  return `import { defineRealtimeSmokeTest } from 'boardsmith/testing/browser';
import { realtimeGame } from '../../src/rules/index.js';

// The in-browser smoke test, which runs on request. \`boardsmith smoke\` serves this game with
// \`boardsmith dev\` from a fresh start and opens two pages: seat 1 on a phone-sized touch screen and
// the next on a desktop, framed by a host page as a platform frames it. It presses each control below
// on seat 1's page, in order, and checks that the page sent an input, that both pages played it, and
// that the state both pages hold after it differs from the state the same steps give without it. Any
// page error fails it.
//
// \`key\` is a key as Playwright names it ('Space', 'ArrowRight', 'w'). \`touch\` is a selector for a
// touch control or an Action Panel button (\`[data-bs-control="<name>"]\`), held at \`at\` (a share of
// its width and height, the middle unless given). List every control a player has, each way it can be
// pressed, in an order where each one changes the state when pressed: seat 1 starts in the top left,
// so it moves away from the edge before Up and Left.
defineRealtimeSmokeTest({
  game: realtimeGame,
  controls: [
    { key: 'Space' },
    { key: 'ArrowRight' },
    { touch: '.bs-touch-action-button' },
    { touch: '.bs-touch-dpad', at: { x: 0.5, y: 0.9 } },
    { touch: '[data-bs-control="paint"]' },
    { touch: '[data-bs-control="right"]' },
    { touch: '[data-bs-control="down"]' },
    { touch: '[data-bs-control="up"]' },
    { touch: '[data-bs-control="left"]' },
  ],
});
`;
}

export function realtimeScaffoldFiles(displayName: string): GeneratedFile[] {
  return [
    { path: 'src/rules/index.ts', content: generateRulesIndexTs() },
    { path: TABLE_UI_ENTRY, content: generateIndexHtml(displayName) },
    { path: 'src/ui/main.ts', content: generateMainTs(displayName) },
    { path: 'src/ui/controls.ts', content: generateControlsTs() },
    { path: 'src/ui/PaintBoard.vue', content: generatePaintBoardVue() },
    { path: 'src/ui/TouchControls.vue', content: generateTouchControlsVue() },
    { path: 'tests/game.test.ts', content: generateTestTs() },
    { path: 'tests/controls.test.ts', content: generateControlsTestTs() },
    { path: 'tests/board.test.ts', content: generateBoardTestTs() },
    { path: SMOKE_SPEC_PATH, content: generateSmokeSpecTs() },
  ];
}
