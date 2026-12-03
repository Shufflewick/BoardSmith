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
      :root {
        color-scheme: light dark;
        --page: #f6f4ef;
        --ink: #1d1b18;
        --empty: #e2ddd3;
        --seat-1: #c2410c;
        --seat-2: #1d4ed8;
        --seat-3: #15803d;
        --seat-4: #7e22ce;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --page: #17161a;
          --ink: #ece9e2;
          --empty: #2c2a31;
          --seat-1: #fb923c;
          --seat-2: #60a5fa;
          --seat-3: #4ade80;
          --seat-4: #c084fc;
        }
      }
      * { margin: 0; box-sizing: border-box; }
      html, body { height: 100%; }
      body {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        padding: 16px;
        background: var(--page);
        color: var(--ink);
        font: 16px/1.4 system-ui, sans-serif;
      }
      #board {
        display: grid;
        grid-template: repeat(var(--size), 1fr) / repeat(var(--size), 1fr);
        gap: 2px;
        width: min(100%, 480px);
        aspect-ratio: 1;
      }
      .cell {
        display: grid;
        place-items: center;
        background: var(--empty);
        border-radius: 3px;
        font-weight: 700;
        color: var(--page);
      }
      .cell.pawn::before {
        content: attr(data-seat);
        display: grid;
        place-items: center;
        width: 70%;
        aspect-ratio: 1;
        border-radius: 50%;
        background: var(--ink);
        color: var(--page);
      }
      #touch { display: none; width: min(100%, 480px); justify-content: space-between; align-items: center; }
      #touch.left-handed { flex-direction: row-reverse; }
      @media (pointer: coarse) {
        #touch { display: flex; }
        #keys { display: none; }
      }
    </style>
  </head>
  <body>
    <h1>${escapeHtml(displayName)}</h1>
    <p id="status" role="status">Connecting...</p>
    <div id="board" aria-hidden="true"></div>
    <p id="keys">Arrow keys or WASD move. Space paints the cell under you.</p>
    <div id="touch"></div>
    <script type="module" src="/src/ui/main.ts"></script>
  </body>
</html>
`;
}

function generateMainTs(): string {
  return `import { startRealtime } from 'boardsmith/realtime';
import { createTouchActionButton, createTouchDpad, handedness } from 'boardsmith/client';
import { BOARD_SIZE, cellIndex, realtimeGame, scores, type Direction, type PaintInput } from '../rules/index.js';

// Keyed by event.code, the physical key, so Shift and Caps Lock never change which key is which.
const KEYS: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right',
};

// The newest key held wins, and a key pressed and let go between two steps still counts once.
const heldKeys: string[] = [];
let tappedKey: Direction | null = null;
let paintKey = false;
let paintTapped = false;

window.addEventListener('keydown', (event) => {
  const direction = KEYS[event.code];
  if (direction !== undefined) {
    event.preventDefault();
    if (!heldKeys.includes(event.code)) heldKeys.push(event.code);
    tappedKey = direction;
  } else if (event.code === 'Space') {
    event.preventDefault();
    paintKey = true;
    paintTapped = true;
  }
});
window.addEventListener('keyup', (event) => {
  const held = heldKeys.indexOf(event.code);
  if (held !== -1) heldKeys.splice(held, 1);
  if (event.code === 'Space') paintKey = false;
});
window.addEventListener('blur', () => {
  heldKeys.length = 0;
  paintKey = false;
});

const dpad = createTouchDpad();
const paintButton = createTouchActionButton({ label: 'Paint' });
const touch = document.querySelector<HTMLElement>('#touch')!;
touch.append(dpad.element, paintButton.element);
const placeControls = () => touch.classList.toggle('left-handed', handedness.get() === 'left');
placeControls();
handedness.onChange(placeControls);

function readInput(): PaintInput | null {
  // Both touch controls are read every step, so a tap on either is never left over for a later one.
  const touchMove = dpad.read();
  const touchPaint = paintButton.read();
  const newest = heldKeys.at(-1);
  const move = (newest === undefined ? undefined : KEYS[newest]) ?? tappedKey ?? touchMove ?? undefined;
  const paint = paintKey || paintTapped || touchPaint;
  tappedKey = null;
  paintTapped = false;
  if (move === undefined && !paint) return null;
  return { ...(move === undefined ? {} : { move }), ...(paint ? { paint } : {}) };
}

const board = document.querySelector<HTMLElement>('#board')!;
board.style.setProperty('--size', String(BOARD_SIZE));
const cells = Array.from({ length: BOARD_SIZE * BOARD_SIZE }, () => board.appendChild(document.createElement('div')));
cells.forEach((cell) => cell.classList.add('cell'));
const status = document.querySelector<HTMLElement>('#status')!;

startRealtime({
  game: realtimeGame,
  readInput,
  draw: ({ current, seat, status: connection }) => {
    const pawns = new Map(current.pawns.map((pawn, index) => [cellIndex(pawn), String(index + 1)]));
    cells.forEach((cell, index) => {
      const painter = current.cells[index];
      cell.style.background = painter === 0 ? '' : \`var(--seat-\${painter})\`;
      cell.classList.toggle('pawn', pawns.has(index));
      cell.dataset.seat = pawns.get(index) ?? '';
      cell.textContent = painter === 0 || pawns.has(index) ? '' : String(painter);
    });
    const you = seat === null ? 'You are watching.' : \`You are seat \${seat}.\`;
    const painted = scores(current).map((score, index) => \`seat \${index + 1}: \${score}\`).join(', ');
    const text = connection === 'playing' ? \`\${you} Cells painted: \${painted}.\` : \`\${you} The game is \${connection}.\`;
    if (status.textContent !== text) status.textContent = text;
  },
  stopped: (error) => {
    status.textContent = \`The game stopped: \${error.message}\`;
  },
});
`;
}

function generateTestTs(): string {
  return `import { describe, expect, it } from 'vitest';
import { playRealtime, type StepRecord } from 'boardsmith/realtime';
import { BOARD_SIZE, realtimeGame, scores, type PaintInput } from '../src/rules/index.js';

const seed = 'test';

// One step of an input log: each seat's input, and the relay's number for the step.
const step = (inputs: StepRecord<PaintInput>['inputs']): StepRecord<PaintInput> => ({ inputs, reveal: 0 });

const play = (steps: StepRecord<PaintInput>[], seats = 2) => playRealtime(realtimeGame, { seed, seats, steps });

describe('the real-time game', () => {
  it('starts each seat in its own corner of an unpainted board', () => {
    const state = play([]);
    expect(state.pawns).toEqual([{ x: 0, y: 0 }, { x: BOARD_SIZE - 1, y: BOARD_SIZE - 1 }]);
    expect(scores(state)).toEqual([0, 0]);
  });

  it('moves a pawn one cell a step while its direction is held, stopping at the edge', () => {
    const state = play(Array.from({ length: BOARD_SIZE + 2 }, () => step({ 1: { move: 'right' } })));
    expect(state.pawns[0]).toEqual({ x: BOARD_SIZE - 1, y: 0 });
  });

  it('paints the cell under the pawn for its seat', () => {
    const state = play([step({ 1: { paint: true } }), step({ 1: { move: 'down', paint: true } }), step({ 2: { paint: true } })]);
    expect(scores(state)).toEqual([2, 1]);
  });

  it('keeps a pawn out of a cell another pawn stands in', () => {
    const toTheCorner = Array.from({ length: BOARD_SIZE }, () => step({ 1: { move: 'right' } }));
    const state = play([...toTheCorner, ...toTheCorner.map(() => step({ 1: { move: 'down' } }))]);
    expect(state.pawns[0]).toEqual({ x: BOARD_SIZE - 1, y: BOARD_SIZE - 2 });
  });

  it('ignores an input it does not know', () => {
    const state = play([step({ 1: { move: 'sideways' } as unknown as PaintInput, 2: 7 as unknown as PaintInput })]);
    expect(state).toEqual(play([]));
  });
});
`;
}

function generateSmokeSpecTs(): string {
  return `import { defineRealtimeSmokeTest } from 'boardsmith/testing/browser';
import { realtimeGame } from '../../src/rules/index.js';

// The in-browser smoke test, which runs on request. \`boardsmith smoke\` serves this game with
// \`boardsmith dev\` from a fresh start and opens two pages: seat 1 on a phone-sized touch screen and
// the next on a desktop. It presses each control below on seat 1's page, in order, and checks that
// the page sent an input, that both pages played it, and that the state both pages hold after it
// differs from the state the same steps give without it. Any page error fails it.
//
// \`key\` is a key as Playwright names it ('Space', 'ArrowRight', 'w'). \`touch\` is a selector for a
// touch control, held at \`at\` (a share of its width and height, the middle unless given). List every
// control a player has, in an order where each one changes the state when pressed.
defineRealtimeSmokeTest({
  game: realtimeGame,
  controls: [
    { key: 'Space' },
    { key: 'ArrowRight' },
    { touch: '.bs-touch-action-button' },
    { touch: '.bs-touch-dpad', at: { x: 0.5, y: 0.9 } },
  ],
});
`;
}

export function realtimeScaffoldFiles(displayName: string): GeneratedFile[] {
  return [
    { path: 'src/rules/index.ts', content: generateRulesIndexTs() },
    { path: TABLE_UI_ENTRY, content: generateIndexHtml(displayName) },
    { path: 'src/ui/main.ts', content: generateMainTs() },
    { path: 'tests/game.test.ts', content: generateTestTs() },
    { path: SMOKE_SPEC_PATH, content: generateSmokeSpecTs() },
  ];
}
