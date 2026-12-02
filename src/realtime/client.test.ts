import { afterEach, describe, expect, it, vi } from 'vitest';
import { INPUT_DELAY_STEPS, STEP_MS, playRealtime, startRealtime, type RealtimeView, type StepRecord } from './index.js';
import { shove, type ShoveInput, type ShoveState } from './shove.test-helper.js';
import { fakeBrowser } from './fake-browser.test-helper.js';

type Step = StepRecord<ShoveInput>;
const right: Step = { inputs: { 1: { move: 'right' } }, reveal: 7 };
const still: Step = { inputs: {}, reveal: 9 };

function page(held: ShoveInput | null = null) {
  const browser = fakeBrowser();
  const views: RealtimeView<ShoveState>[] = [];
  const input = { held };
  const client = startRealtime({ game: shove, readInput: () => input.held, draw: (view) => views.push(view) });
  return { ...browser, views, input, client };
}

const start = (seat: number | null, steps: Step[] = []) => ({ type: 'start', seed: 's', seats: 2, seat, steps });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('startRealtime, the client runtime', () => {
  it('connects to the relay on its own page\'s host', () => {
    const { socket } = page();
    expect(socket().url).toBe('ws://localhost:5173/__boardsmith/realtime');
  });

  it('draws nothing until the relay says which seat this page plays, then draws every frame', () => {
    const { socket, frame, views } = page();
    frame(0);
    expect(views).toHaveLength(0);
    socket().receive(start(1));
    frame(10);
    frame(20);
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({ seat: 1, seats: 2, alpha: 1 });
    expect(views[0].current).toEqual(playRealtime(shove, { seed: 's', seats: 2, steps: [] }));
  });

  it('plays the steps it missed before drawing again, and draws once, as a late or throttled page must', () => {
    const { socket, frame, views } = page();
    socket().receive(start(2, [right, right]));
    socket().receive({ type: 'step', index: 2, step: still });
    socket().receive({ type: 'step', index: 3, step: right });
    frame(100);
    expect(views).toHaveLength(1);
    expect(views[0].current).toEqual(playRealtime(shove, { seed: 's', seats: 2, steps: [right, right, still, right] }));
    expect(views[0].previous).toEqual(playRealtime(shove, { seed: 's', seats: 2, steps: [right, right, still] }));
  });

  it('smooths between the last two states by how much of a step has passed since the last one ran', () => {
    const { socket, frame, views } = page();
    socket().receive(start(1));
    socket().receive({ type: 'step', index: 0, step: right });
    frame(1000);
    frame(1000 + STEP_MS / 2);
    frame(1000 + STEP_MS * 3);
    expect(views.map((view) => view.alpha)).toEqual([0, 0.5, 1]);
  });

  it(`sends the held input for ${INPUT_DELAY_STEPS} steps after each step that arrives, and nothing while nothing is held`, () => {
    const { socket, input } = page({ move: 'down' });
    socket().receive(start(1, [still]));
    socket().receive({ type: 'step', index: 1, step: still });
    input.held = null;
    socket().receive({ type: 'step', index: 2, step: still });
    input.held = { move: 'left', push: true };
    socket().receive({ type: 'step', index: 3, step: still });
    expect(socket().sent).toEqual([
      { type: 'input', step: 1 + INPUT_DELAY_STEPS, input: { move: 'down' } },
      { type: 'input', step: 3 + INPUT_DELAY_STEPS, input: { move: 'left', push: true } },
    ]);
  });

  it('sends no input from a page that watches without a seat', () => {
    const { socket } = page({ move: 'down' });
    socket().receive(start(null));
    socket().receive({ type: 'step', index: 0, step: still });
    expect(socket().sent).toEqual([]);
  });

  it('refuses a step the relay sends out of order, since playing it would split this page from the others', () => {
    const { socket } = page();
    socket().receive(start(1, [still]));
    expect(() => socket().receive({ type: 'step', index: 3, step: still })).toThrow(
      'The relay sent step 3, but this page expected step 1 next.',
    );
  });

  it('says so when the relay closes the connection, and draws no more', () => {
    const { socket, frame, views } = page();
    socket().receive(start(1));
    expect(() => socket().close()).toThrow('The relay closed the connection, so this game has stopped. Reload the page to rejoin.');
    frame(10);
    expect(views).toHaveLength(0);
  });

  it('stops drawing and closes the socket when the page stops it', () => {
    const { socket, frame, views, client } = page();
    socket().receive(start(1));
    client.stop();
    frame(10);
    expect(socket().closed).toBe(true);
    expect(views).toHaveLength(0);
  });
});
