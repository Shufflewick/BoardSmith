import { afterEach, describe, expect, it, vi } from 'vitest';
import { INPUT_DELAY_STEPS, STEP_MS, playRealtime, startRealtime, stateChecksum, type RealtimeView, type StepRecord } from './index.js';
import { shove, type ShoveInput, type ShoveState } from './shove.test-helper.js';
import type { RealtimeGame } from './index.js';
import { fakeBrowser } from './fake-browser.test-helper.js';

type Step = StepRecord<ShoveInput>;
const right: Step = { inputs: { 1: { move: 'right' } }, reveal: 7 };
const still: Step = { inputs: {}, reveal: 9 };

function page(held: ShoveInput | null = null, game: RealtimeGame<ShoveState, ShoveInput> = shove, draw = (_view: RealtimeView<ShoveState>) => {}) {
  const browser = fakeBrowser();
  const views: RealtimeView<ShoveState>[] = [];
  const stops: string[] = [];
  const input = { held };
  const client = startRealtime({
    game,
    readInput: () => input.held,
    draw: (view) => {
      draw(view);
      views.push(view);
    },
    stopped: (error) => stops.push(error.message),
  });
  return { ...browser, views, stops, input, client };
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

  it('sends the relay a checksum of its state after each step it runs, in one message a frame', () => {
    const { socket, frame } = page();
    const checksumAfter = (steps: Step[]) => stateChecksum(playRealtime(shove, { seed: 's', seats: 2, steps }));
    socket().receive(start(1, [right, right]));
    socket().receive({ type: 'step', index: 2, step: still });
    frame(10);
    frame(20);
    socket().receive({ type: 'step', index: 3, step: right });
    frame(30);
    expect(socket().sent).toEqual([
      { type: 'checksums', from: 0, checksums: [checksumAfter([right]), checksumAfter([right, right]), checksumAfter([right, right, still])] },
      { type: 'checksums', from: 3, checksums: [checksumAfter([right, right, still, right])] },
    ]);
  });

  it('answers the relay\'s request for its state after a step by playing again the steps it holds', () => {
    const { socket, frame } = page();
    socket().receive(start(null, [right, still, right]));
    frame(10);
    socket().sent.length = 0;
    socket().receive({ type: 'capture', step: 1 });
    expect(socket().sent).toEqual([{ type: 'state', step: 1, state: playRealtime(shove, { seed: 's', seats: 2, steps: [right, still] }) }]);
  });

  it('stops when the relay asks for its state after a step it has not played', () => {
    const { socket, frame, stops } = page();
    socket().receive(start(1, [right]));
    frame(10);
    socket().receive({ type: 'capture', step: 1 });
    expect(stops).toEqual(['The relay asked for this page\'s state after step 1, but this page has not played it yet: it has played 1 so far.']);
  });

  it('stops, saying where, when a step leaves a state it cannot check against the other pages', () => {
    const fractional: RealtimeGame<ShoveState, ShoveInput> = {
      setup: shove.setup,
      step: (state) => ({ ...state, pawns: state.pawns.map((pawn) => ({ ...pawn, x: pawn.x + 0.5 })) }),
    };
    const { socket, frame, stops } = page(null, fractional);
    socket().receive(start(1, [still]));
    frame(10);
    expect(stops).toEqual([expect.stringContaining('but state.pawns[0].x is 0.5.')]);
  });

  it('stops on a step the relay sends out of order, since playing it would split this page from the others', () => {
    const { socket, frame, views, stops } = page();
    socket().receive(start(1, [still]));
    socket().receive({ type: 'step', index: 3, step: still });
    frame(10);
    expect(stops).toEqual(['The relay sent step 3, but this page expected step 1 next.']);
    expect(views).toHaveLength(0);
  });

  it('tells the page when the relay closes the connection, and draws no more', () => {
    const { socket, frame, views, stops } = page();
    socket().receive(start(1));
    socket().close();
    frame(10);
    expect(stops).toEqual(['The relay closed the connection, so this game has stopped. Reload the page to rejoin.']);
    expect(views).toHaveLength(0);
  });

  it('tells the page once and draws no more when a step throws, rather than freezing on the last frame', () => {
    const broken: RealtimeGame<ShoveState, ShoveInput> = {
      setup: shove.setup,
      step: () => {
        throw new Error('This step cannot run.');
      },
    };
    const { socket, frame, views, stops } = page(null, broken);
    socket().receive(start(1));
    frame(10);
    socket().receive({ type: 'step', index: 0, step: still });
    frame(20);
    frame(30);
    expect(stops).toEqual(['This step cannot run.']);
    expect(views).toHaveLength(1);
  });

  it('tells the page and draws no more when its own draw throws', () => {
    const { socket, frame, stops } = page(null, shove, () => {
      throw new Error('The canvas is gone.');
    });
    socket().receive(start(1));
    frame(10);
    frame(20);
    expect(stops).toEqual(['The canvas is gone.']);
  });

  it('stops drawing and closes the socket when the page stops it, without calling that a failure', () => {
    const { socket, frame, views, stops, client } = page();
    socket().receive(start(1));
    client.stop();
    frame(10);
    expect(socket().closed).toBe(true);
    expect(views).toHaveLength(0);
    expect(stops).toEqual([]);
  });
});
