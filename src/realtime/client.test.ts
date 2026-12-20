import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CAPTURE_BATCH_STEPS,
  playRealtime,
  RECONNECT_DELAYS_MS,
  RELAY_ADDRESS_TIMEOUT_MS,
  startRealtime,
  type RealtimeClientOptions,
  type RealtimeView,
} from './index.js';
import { INPUT_DELAY_STEPS, REALTIME_BRIDGE_SOURCE, REALTIME_HOST_PARAM, REALTIME_PROTOCOL_VERSION, stateChecksum, type SnapshotBase, type StepRecord } from './protocol.js';
import { shove, type ShoveInput, type ShoveState } from './shove.test-helper.js';
import type { RealtimeGame, RealtimeOutcome } from './index.js';
import { fakeBrowser, FakeSocket } from './fake-browser.test-helper.js';
import { joinRealtimeHost } from './client.js';

type Step = StepRecord<ShoveInput>;
const right: Step = { inputs: { 1: { move: 'right' } }, reveal: 7 };
const still: Step = { inputs: {}, reveal: 9 };
const match = { id: 'm-1', seed: 's', seats: 2 };
const playing = { paused: false, stepsPerSecond: 20 };
const after = (steps: Step[]) => playRealtime(shove, { seed: 's', seats: 2, steps });
const checksumAfter = (steps: Step[]) => stateChecksum(after(steps));
// Ends once seat 1's pawn has left its start, naming seat 1 the winner.
const ended: RealtimeGame<ShoveState, ShoveInput> = { ...shove, outcome: (state) => (state.pawns[0].x > 0 ? { winners: [1] } : null) };

function page(
  held: ShoveInput | null = null,
  game: RealtimeGame<ShoveState, ShoveInput> = shove,
  draw = (_view: RealtimeView<ShoveState>) => {},
  connect?: RealtimeClientOptions<ShoveState, ShoveInput>['connect'],
) {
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
    connect,
  });
  return { ...browser, views, stops, input, client };
}

const snapshot = (seat: number | null, steps: Step[] = [], base: SnapshotBase = { from: 'setup' }, status = playing) => ({
  type: 'snapshot',
  version: REALTIME_PROTOCOL_VERSION,
  match,
  seat,
  base,
  steps,
  status,
});

// Opens the page's socket and installs a snapshot on it, as the relay answers the page's hello.
function joined(socket: FakeSocket, ...args: Parameters<typeof snapshot>) {
  socket.open();
  socket.receive(snapshot(...args));
  socket.sent.length = 0;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('startRealtime, the client runtime', () => {
  it('connects to the relay on its own page\'s host and says hello, holding no match yet, once the socket opens', () => {
    const { socket } = page();
    expect(socket().url).toBe('ws://localhost:5173/__boardsmith/realtime');
    expect(socket().sent).toEqual([]);
    socket().open();
    expect(socket().sent).toEqual([{ type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: null, seat: null, held: null }]);
  });

  it('draws nothing until the relay sends a snapshot of the match, then draws every frame', () => {
    const { socket, frame, views } = page();
    frame(0);
    expect(views).toHaveLength(0);
    joined(socket(), 1);
    frame(10);
    frame(20);
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({ seat: 1, seats: 2, alpha: 1, status: 'playing', stepsPerSecond: 20 });
    expect(views[0].current).toEqual(after([]));
  });

  it('plays the steps it missed before drawing again, and draws once, as a late or throttled page must', () => {
    const { socket, frame, views } = page();
    joined(socket(), 2, [right, right]);
    socket().receive({ type: 'step', index: 2, step: still });
    socket().receive({ type: 'step', index: 3, step: right });
    frame(100);
    expect(views).toHaveLength(1);
    expect(views[0].current).toEqual(after([right, right, still, right]));
    expect(views[0].previous).toEqual(after([right, right, still]));
  });

  it('installs a snapshot state and plays the steps after it, numbered from the step after the state', () => {
    const { socket, frame, views } = page();
    joined(socket(), 1, [right], { from: 'state', step: 1, checksum: checksumAfter([right, still]), state: after([right, still]) });
    frame(10);
    expect(views[0].current).toEqual(after([right, still, right]));
    expect(socket().sent).toEqual([{ type: 'checksums', snapshot: 1, from: 2, checksums: [checksumAfter([right, still, right])] }]);
  });

  it('refuses a snapshot whose state is not the one its checksum names', () => {
    const { socket, stops } = page();
    socket().open();
    socket().receive(snapshot(1, [], { from: 'state', step: 1, checksum: 5, state: after([right, still]) }));
    expect(stops).toEqual([`The relay sent a snapshot this page cannot install: its state after step 1 has checksum ${checksumAfter([right, still])}, not the 5 it claims.`]);
  });

  it('refuses a relay that speaks another protocol version, saying what to do', () => {
    const { socket, stops } = page();
    socket().open();
    socket().receive({ ...snapshot(1), version: REALTIME_PROTOCOL_VERSION + 1 });
    expect(stops).toEqual([expect.stringContaining('The game page and its relay come from different BoardSmith versions')]);
  });

  it('smooths between the last two states by how much of a step has passed, at the relay\'s speed', () => {
    const { socket, frame, views } = page();
    joined(socket(), 1);
    socket().receive({ type: 'step', index: 0, step: right });
    frame(1000);
    frame(1025);
    frame(1150);
    socket().receive({ type: 'status', status: { paused: false, stepsPerSecond: 10 } });
    socket().receive({ type: 'step', index: 1, step: right });
    frame(2000);
    frame(2025);
    expect(views.map((view) => view.alpha)).toEqual([0, 0.5, 1, 0, 0.25]);
    expect(views.at(-1)).toMatchObject({ status: 'playing', stepsPerSecond: 10 });
  });

  it('stops smoothing while the relay is paused, and says so', () => {
    const { socket, frame, views } = page();
    joined(socket(), 1);
    socket().receive({ type: 'step', index: 0, step: right });
    socket().receive({ type: 'status', status: { paused: true, stepsPerSecond: 20 } });
    frame(1000);
    expect(views[0]).toMatchObject({ alpha: 1, status: 'paused' });
  });

  it(`sends the held input for ${INPUT_DELAY_STEPS} steps after each step that arrives, and nothing while nothing is held`, () => {
    const { socket, input } = page({ move: 'down' });
    joined(socket(), 1, [still]);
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
    joined(socket(), null);
    socket().receive({ type: 'step', index: 0, step: still });
    expect(socket().sent).toEqual([]);
  });

  it('sends the relay a checksum of its state after each step it runs, in one message a frame', () => {
    const { socket, frame } = page();
    joined(socket(), 1, [right, right]);
    socket().receive({ type: 'step', index: 2, step: still });
    frame(10);
    frame(20);
    socket().receive({ type: 'step', index: 3, step: right });
    frame(30);
    expect(socket().sent).toEqual([
      { type: 'checksums', snapshot: 1, from: 0, checksums: [checksumAfter([right]), checksumAfter([right, right]), checksumAfter([right, right, still])] },
      { type: 'checksums', snapshot: 1, from: 3, checksums: [checksumAfter([right, right, still, right])] },
    ]);
  });

  it('asks the relay to pause, resume or change speed, and refuses to while it is not connected', () => {
    const { socket, client } = page();
    expect(() => client.control({ command: 'pause' })).toThrow('Cannot pause while the page is not connected to the relay.');
    joined(socket(), 1);
    client.control({ command: 'pause' });
    client.control({ command: 'speed', stepsPerSecond: 40 });
    expect(socket().sent).toEqual([
      { type: 'control', command: 'pause' },
      { type: 'control', command: 'speed', stepsPerSecond: 40 },
    ]);
  });

  it('answers a capture by playing the steps the capture carries from setup, not steps of its own', () => {
    const { socket, frame } = page();
    joined(socket(), null, [right, still, right]);
    frame(10);
    socket().sent.length = 0;
    socket().receive({ type: 'capture', step: 1, base: { from: 'setup' }, steps: [still, still] });
    expect(socket().sent).toEqual([{ type: 'state', step: 1, state: after([still, still]) }]);
  });

  it('answers a capture from the state the capture carries, checking it first', () => {
    const { socket, frame, stops } = page();
    joined(socket(), null, [still, still, still]);
    frame(10);
    socket().sent.length = 0;
    const base = { from: 'state', step: 1, checksum: checksumAfter([right, right]), state: after([right, right]) };
    socket().receive({ type: 'capture', step: 2, base, steps: [still] });
    expect(socket().sent).toEqual([{ type: 'state', step: 2, state: after([right, right, still]) }]);
    socket().receive({ type: 'capture', step: 2, base: { ...base, checksum: 5 }, steps: [still] });
    expect(stops).toEqual([`The relay sent a capture this page cannot play from: its state after step 1 has checksum ${checksumAfter([right, right])}, not the 5 it claims.`]);
  });

  it('answers a capture of the state it holds with that state, and stops when it holds another', () => {
    const { socket, frame, stops } = page();
    joined(socket(), 1, [right]);
    frame(10);
    socket().sent.length = 0;
    socket().receive({ type: 'capture', step: 0, base: { from: 'held', step: 0, checksum: checksumAfter([right]) }, steps: [] });
    expect(socket().sent).toEqual([{ type: 'state', step: 0, state: after([right]) }]);
    socket().receive({ type: 'capture', step: 1, base: { from: 'held', step: 1, checksum: 5 }, steps: [] });
    expect(stops).toEqual(['The relay asked this page for its state after step 1 of match m-1, but it holds its state after step 0.']);
  });

  it(`plays a long capture ${CAPTURE_BATCH_STEPS} steps at a time, letting the browser run between batches`, () => {
    vi.useFakeTimers();
    let calls = 0;
    const counted: RealtimeGame<ShoveState, ShoveInput> = { ...shove, step: (state, step) => ((calls += 1), shove.step(state, step)) };
    const { socket } = page(null, counted);
    joined(socket(), null);
    const steps = Array.from({ length: CAPTURE_BATCH_STEPS * 2 + 3 }, (_, index) => (index % 2 === 0 ? right : still));
    socket().receive({ type: 'capture', step: steps.length - 1, base: { from: 'setup' }, steps });
    const batches = [calls];
    for (let timer = 0; timer < 2; timer += 1) {
      vi.advanceTimersToNextTimer();
      batches.push(calls);
    }
    expect(batches).toEqual([CAPTURE_BATCH_STEPS, CAPTURE_BATCH_STEPS * 2, CAPTURE_BATCH_STEPS * 2 + 3]);
    expect(socket().sent).toEqual([{ type: 'state', step: steps.length - 1, state: after(steps) }]);
  });

  it('sends no state from a capture it was still playing when its connection closed', () => {
    vi.useFakeTimers();
    const { socket } = page();
    joined(socket(), null);
    const asked = socket();
    asked.receive({ type: 'capture', step: CAPTURE_BATCH_STEPS, base: { from: 'setup' }, steps: Array.from({ length: CAPTURE_BATCH_STEPS + 1 }, () => still) });
    asked.close();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    socket().open();
    expect(asked.sent).toEqual([]);
    expect(socket().sent.map((message) => (message as { type: string }).type)).toEqual(['hello']);
  });

  it('draws the game\'s outcome from the state each step leaves: null while it plays, its winners once it ends', () => {
    const { socket, frame, views } = page(null, ended);
    joined(socket(), 1);
    frame(10);
    socket().receive({ type: 'step', index: 0, step: right });
    frame(20);
    expect(views.map((view) => view.outcome)).toEqual([null, { winners: [1] }]);
  });

  it('draws the outcome of a match that ended before the page joined, from the snapshot it installs', () => {
    const { socket, frame, views } = page(null, ended);
    joined(socket(), null, [], { from: 'state', step: 0, checksum: checksumAfter([right]), state: after([right]) });
    frame(10);
    expect(views[0].outcome).toEqual({ winners: [1] });
  });

  it('stops, saying what it takes, when the game names a winner that is not a seat of the match, or one twice, or a draw with winners', () => {
    const outcomes = [{ winners: [3] }, { winners: [0] }, { winners: [1, 1] }, { winners: [1.5] }, { draw: true, winners: [] }, { draw: false }, { draw: 'yes' }];
    for (const outcome of outcomes) {
      const { socket, frame, stops } = page(null, { ...shove, outcome: () => outcome as RealtimeOutcome });
      joined(socket(), 1);
      frame(10);
      expect(stops).toEqual([
        'realtimeGame.outcome must return null while the match plays, or once it ends { winners }, each winner a seat from 1 to 2 named once ' +
          `(none when nobody wins), or { draw: true } for a draw, but it returned ${JSON.stringify(outcome)}.`,
      ]);
    }
  });

  it('stops, saying where, when a step leaves a state it cannot check against the other pages', () => {
    const fractional: RealtimeGame<ShoveState, ShoveInput> = {
      ...shove,
      step: (state) => ({ ...state, pawns: state.pawns.map((pawn) => ({ ...pawn, x: pawn.x + 0.5 })) }),
    };
    const { socket, frame, stops } = page(null, fractional);
    joined(socket(), 1, [still]);
    frame(10);
    expect(stops).toEqual([expect.stringContaining('but state.pawns[0].x is 0.5.')]);
  });

  it('stops on a step the relay sends out of order, or before any snapshot, since playing it would split this page from the others', () => {
    const { socket, frame, views, stops } = page();
    joined(socket(), 1, [still]);
    socket().receive({ type: 'step', index: 3, step: still });
    frame(10);
    expect(stops).toEqual(['The relay sent step 3, but this page expected step 1 next.']);
    expect(views).toHaveLength(0);
    const early = page();
    early.socket().open();
    early.socket().receive({ type: 'step', index: 0, step: still });
    expect(early.stops).toEqual(['The relay sent a step message before a snapshot of the match.']);
  });

  it('stops when the relay refuses it, showing the relay\'s reason, and does not reconnect', () => {
    vi.useFakeTimers();
    const { socket, stops } = page();
    socket().open();
    socket().receive({ type: 'refused', reason: 'This match is full.' });
    vi.runAllTimers();
    expect(stops).toEqual(['This match is full.']);
    expect(FakeSocket.opened).toHaveLength(1);
  });

  it('tells the page once and draws no more when a step throws, rather than freezing on the last frame', () => {
    const broken: RealtimeGame<ShoveState, ShoveInput> = {
      ...shove,
      step: () => {
        throw new Error('This step cannot run.');
      },
    };
    const { socket, frame, views, stops } = page(null, broken);
    joined(socket(), 1);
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
    joined(socket(), 1);
    frame(10);
    frame(20);
    expect(stops).toEqual(['The canvas is gone.']);
  });

  it('stops drawing and closes the socket when the page stops it, without calling that a failure', () => {
    const { socket, frame, views, stops, client } = page();
    joined(socket(), 1);
    client.stop();
    frame(10);
    expect(socket().closed).toBe(true);
    expect(views).toHaveLength(0);
    expect(stops).toEqual([]);
  });
});

describe('a real-time page that loses its relay', () => {
  it('keeps its state, reconnects, says which state it holds, and goes on from there when the relay says to keep it', () => {
    vi.useFakeTimers();
    const { socket, frame, views } = page({ move: 'down' });
    joined(socket(), 2, [right]);
    frame(10);
    socket().receive({ type: 'step', index: 1, step: still });
    const lost = socket();
    lost.close();
    frame(20);
    expect(views.at(-1)).toMatchObject({ status: 'reconnecting', alpha: 1 });
    expect(views.at(-1)!.current).toEqual(after([right]));
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    expect(socket()).not.toBe(lost);
    socket().open();
    expect(socket().sent).toEqual([{ type: 'hello', version: REALTIME_PROTOCOL_VERSION, match, seat: 2, held: { step: 0, checksum: checksumAfter([right]) } }]);
    socket().receive(snapshot(2, [still, right], { from: 'held', step: 0, checksum: checksumAfter([right]) }));
    frame(30);
    expect(views.at(-1)).toMatchObject({ status: 'playing' });
    expect(views.at(-1)!.current).toEqual(after([right, still, right]));
    expect(socket().sent.at(-1)).toEqual({ type: 'checksums', snapshot: 1, from: 1, checksums: [checksumAfter([right, still]), checksumAfter([right, still, right])] });
  });

  it('starts a match that names a scenario from that scenario, and names it again when it reconnects', () => {
    vi.useFakeTimers();
    const cornered: RealtimeGame<ShoveState, ShoveInput> = { ...shove, scenarios: { Cornered: (setup) => ({ ...shove.setup(setup), gem: { x: 0, y: 0 } }) } };
    const { socket, frame, views } = page(null, cornered);
    const fromScenario = { ...match, scenario: 'Cornered' };
    socket().open();
    socket().receive({ ...snapshot(1), match: fromScenario });
    frame(10);
    expect(views[0].current).toEqual(playRealtime(cornered, { ...fromScenario, steps: [] }));
    expect(views[0].current.gem).toEqual({ x: 0, y: 0 });
    socket().close();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    socket().open();
    expect(socket().sent).toEqual([{ type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: fromScenario, seat: 1, held: null }]);
  });

  it('stops when told to keep a state it does not hold', () => {
    vi.useFakeTimers();
    const { socket, frame, stops } = page();
    joined(socket(), 1, [right]);
    frame(10);
    socket().close();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    socket().open();
    socket().receive(snapshot(1, [], { from: 'held', step: 4, checksum: 1 }));
    expect(stops).toEqual(['The relay told this page to keep its state after step 4 of match m-1, but it holds its state after step 0.']);
  });

  it('waits longer before each try to reconnect, then keeps trying at the longest wait and never gives up (#1982)', () => {
    vi.useFakeTimers();
    const { socket, stops } = page();
    joined(socket(), 1);
    for (const delay of [...RECONNECT_DELAYS_MS, RECONNECT_DELAYS_MS.at(-1)!, RECONNECT_DELAYS_MS.at(-1)!]) {
      const opened = FakeSocket.opened.length;
      socket().close();
      vi.advanceTimersByTime(delay - 1);
      expect(FakeSocket.opened).toHaveLength(opened);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.opened).toHaveLength(opened + 1);
    }
    expect(stops).toEqual([]);
  });

  const nudges: Array<[string, (browser: ReturnType<typeof page>) => void]> = [
    ['the page becomes visible again', (browser) => browser.visibility('visible')],
    ['the browser comes back online', (browser) => browser.windowEvent('online')],
    ['the browser restores the page from its back-forward cache', (browser) => browser.windowEvent('pageshow', { persisted: true })],
  ];
  it.each(nudges)('tries again at once when %s, waiting the shortest delay after that (#1982)', (_when, nudge) => {
    vi.useFakeTimers();
    const browser = page();
    joined(browser.socket(), 1);
    for (const delay of RECONNECT_DELAYS_MS.slice(0, 3)) {
      browser.socket().close();
      vi.advanceTimersByTime(delay);
    }
    browser.socket().close();
    const opened = FakeSocket.opened.length;
    nudge(browser);
    expect(FakeSocket.opened).toHaveLength(opened + 1);
    browser.socket().close();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    expect(FakeSocket.opened).toHaveLength(opened + 2);
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS.at(-1)!);
    expect(FakeSocket.opened).toHaveLength(opened + 2);
    expect(browser.stops).toEqual([]);
  });

  it.each(nudges)('starts its delays afresh when %s while a try is still under way (#1982)', (_when, nudge) => {
    vi.useFakeTimers();
    const browser = page();
    joined(browser.socket(), 1);
    for (const delay of RECONNECT_DELAYS_MS.slice(0, 3)) {
      browser.socket().close();
      vi.advanceTimersByTime(delay);
    }
    const opened = FakeSocket.opened.length;
    nudge(browser);
    expect(FakeSocket.opened).toHaveLength(opened);
    browser.socket().close();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    expect(FakeSocket.opened).toHaveLength(opened + 1);
  });

  it('waits out its delay when the page is shown fresh, hidden, or comes online hidden, and ignores every nudge while connected or once stopped (#1982)', () => {
    vi.useFakeTimers();
    const browser = page();
    joined(browser.socket(), 1);
    const nudgeAll = () => {
      for (const [, nudge] of nudges) nudge(browser);
    };
    nudgeAll();
    expect(FakeSocket.opened).toHaveLength(1);
    browser.socket().close();
    browser.windowEvent('pageshow', { persisted: false });
    browser.visibility('hidden');
    browser.windowEvent('online');
    expect(FakeSocket.opened).toHaveLength(1);
    browser.client.stop();
    nudgeAll();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS.at(-1)!);
    expect(FakeSocket.opened).toHaveLength(1);
  });

  it('counts its tries afresh once a snapshot arrives', () => {
    vi.useFakeTimers();
    const { socket, stops } = page();
    joined(socket(), 1);
    for (let round = 0; round < RECONNECT_DELAYS_MS.length * 2; round += 1) {
      socket().close();
      vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
      joined(socket(), 1);
    }
    expect(stops).toEqual([]);
  });

  it('opens each try through the platform\'s connect, which may authorise it first, and stops with the error connect throws', async () => {
    vi.useFakeTimers();
    const tries: Array<'first' | 'second' | 'third'> = [];
    const connect = () => {
      tries.push(tries.length === 0 ? 'first' : tries.length === 1 ? 'second' : 'third');
      if (tries.length === 3) throw new Error('You are no longer seated at this table.');
      return tries.length === 1 ? new WebSocket('wss://relay.example/m-1?ticket=a') : Promise.resolve(new WebSocket('wss://relay.example/m-1?ticket=b'));
    };
    const { stops } = page(null, shove, () => {}, connect);
    const first = FakeSocket.opened[0];
    expect(first.url).toBe('wss://relay.example/m-1?ticket=a');
    joined(first, 1);
    first.close();
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    const second = FakeSocket.opened[1];
    expect(second.url).toBe('wss://relay.example/m-1?ticket=b');
    second.open();
    expect(second.sent).toEqual([expect.objectContaining({ type: 'hello', match })]);
    second.close();
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[1]);
    expect(tries).toEqual(['first', 'second', 'third']);
    expect(stops).toEqual(['You are no longer seated at this table.']);
  });

  it('tries again when the platform\'s connect hands over a socket that closed while it was authorising', async () => {
    vi.useFakeTimers();
    const connect = async () => {
      const socket = new WebSocket('wss://relay.example/m-1');
      (socket as unknown as FakeSocket).close();
      return socket;
    };
    const { stops } = page(null, shove, () => {}, connect);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    expect(FakeSocket.opened).toHaveLength(2);
    expect(stops).toEqual([]);
  });
});

describe('a real-time page its host frames', () => {
  const HOSTED = `https://games.example/g/index.html?${REALTIME_HOST_PARAM}`;
  const request = (requestId: string) => ({ source: REALTIME_BRIDGE_SOURCE, type: 'relay-request', version: REALTIME_PROTOCOL_VERSION, requestId });
  const address = (requestId: string, url: string) => ({ source: REALTIME_BRIDGE_SOURCE, type: 'relay-address', requestId, url });

  function hosted(href = HOSTED, framed = true, game = shove) {
    const browser = fakeBrowser(href, framed);
    const stops: string[] = [];
    const views: RealtimeView<ShoveState>[] = [];
    const client = startRealtime({ game, readInput: () => null, draw: (view) => views.push(view), stopped: (error) => stops.push(error.message) });
    const lastId = () => (browser.posted.at(-1) as { requestId: string }).requestId;
    return { ...browser, stops, views, lastId, client };
  }

  it('names each seat as the host\'s latest answer does, and "Seat N" for a seat it leaves unnamed or when it names none', async () => {
    vi.useFakeTimers();
    const { message, lastId, frame, views } = hosted();
    message({ ...address(lastId(), 'wss://relay.example/t-1'), names: ['Ada', null] });
    await vi.advanceTimersByTimeAsync(0);
    joined(FakeSocket.opened[0], 1);
    frame(10);
    expect(views.at(-1)!.names).toEqual(['Ada', 'Seat 2']);
    FakeSocket.opened[0].close();
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    message(address(lastId(), 'wss://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    joined(FakeSocket.opened[1], 1);
    frame(20);
    expect(views.at(-1)!.names).toEqual(['Seat 1', 'Seat 2']);
  });

  it('stops, saying why, when the host names a different number of seats than the match has', async () => {
    vi.useFakeTimers();
    const { message, lastId, stops } = hosted();
    message({ ...address(lastId(), 'wss://relay.example/t-1'), names: ['Ada', 'Grace', 'Edsger'] });
    await vi.advanceTimersByTimeAsync(0);
    joined(FakeSocket.opened[0], 1);
    expect(stops).toEqual([
      'The host gave names for 3 seats, but match m-1 has 2. A host names every seat of the match, in seat order, or none.',
    ]);
  });

  it('asks the window that frames it for the relay address on every try, and opens the address each answer gives', async () => {
    vi.useFakeTimers();
    const { posted, message, lastId, stops } = hosted();
    expect(FakeSocket.opened).toEqual([]);
    expect(posted).toEqual([request(lastId())]);
    message(address(lastId(), 'wss://relay.example/t-1?code=a'));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.opened.map((socket) => socket.url)).toEqual(['wss://relay.example/t-1?code=a']);
    joined(FakeSocket.opened[0], 1);
    FakeSocket.opened[0].close();
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    expect(posted).toHaveLength(2);
    expect(posted[1]).toEqual(request(lastId()));
    expect(lastId()).not.toBe((posted[0] as { requestId: string }).requestId);
    message(address(lastId(), 'wss://relay.example/t-1?code=b'));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.opened.map((socket) => socket.url)).toEqual(['wss://relay.example/t-1?code=a', 'wss://relay.example/t-1?code=b']);
    expect(stops).toEqual([]);
  });

  it('takes an answer only from the window that frames it, and only to its current request', async () => {
    vi.useFakeTimers();
    const { message, lastId } = hosted();
    message(address(lastId(), 'wss://evil.example/'), { postMessage: () => {} });
    message(address('another-request', 'wss://evil.example/'));
    message({ source: 'shufflewick-game', type: 'state', requestId: lastId() });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.opened).toEqual([]);
    message(address(lastId(), 'wss://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.opened.map((socket) => socket.url)).toEqual(['wss://relay.example/t-1']);
  });

  it('waits on through the host\'s safe area, look and bar, which answer no request, even a bar it cannot read (#2083, review F1)', async () => {
    vi.useFakeTimers();
    const { message, lastId, stops } = hosted();
    message({ source: REALTIME_BRIDGE_SOURCE, type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 });
    message({ source: REALTIME_BRIDGE_SOURCE, type: 'realtime_theme', scheme: 'dark' });
    message({ source: REALTIME_BRIDGE_SOURCE, type: 'host_chrome', items: ['home', 'leave'] });
    message({ source: REALTIME_BRIDGE_SOURCE, type: 'host_chrome', items: ['settings'] });
    message(address(lastId(), 'wss://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.opened.map((socket) => socket.url)).toEqual(['wss://relay.example/t-1']);
    expect(stops).toEqual([]);
  });

  it('stops with the host\'s reason when the host refuses, and asks no more', async () => {
    vi.useFakeTimers();
    const { posted, message, lastId, stops } = hosted();
    message({ source: REALTIME_BRIDGE_SOURCE, type: 'relay-refused', requestId: lastId(), reason: 'You are no longer seated at this table.' });
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS.at(-1)! + RELAY_ADDRESS_TIMEOUT_MS);
    expect(stops).toEqual(['You are no longer seated at this table.']);
    expect(posted).toHaveLength(1);
    expect(FakeSocket.opened).toEqual([]);
  });

  it('opens no socket from an address that arrives after the page stopped, so the one-time address stays unused', async () => {
    vi.useFakeTimers();
    const { message, lastId, client, stops } = hosted();
    client.stop();
    message(address(lastId(), 'wss://relay.example/t-1?code=a'));
    await vi.advanceTimersByTimeAsync(RELAY_ADDRESS_TIMEOUT_MS + RECONNECT_DELAYS_MS[0]);
    expect(FakeSocket.opened).toEqual([]);
    expect(stops).toEqual([]);
  });

  it('stops, saying what it takes, when the host answers with a message it cannot read', async () => {
    vi.useFakeTimers();
    const { message, lastId, stops } = hosted();
    message(address(lastId(), 'https://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(stops).toEqual([expect.stringMatching(/^A real-time page takes \{ "source": "boardsmith-realtime", "type": "relay-address", /)]);
  });

  it(`counts a request the host leaves unanswered for ${RELAY_ADDRESS_TIMEOUT_MS} ms as a failed try, and keeps asking after each reconnect delay`, async () => {
    vi.useFakeTimers();
    const { posted, message, lastId, stops } = hosted();
    const first = lastId();
    await vi.advanceTimersByTimeAsync(RELAY_ADDRESS_TIMEOUT_MS - 1);
    expect(posted).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1 + RECONNECT_DELAYS_MS[0]);
    expect(posted).toHaveLength(2);
    message(address(first, 'wss://relay.example/late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.opened).toEqual([]);
    for (const delay of [...RECONNECT_DELAYS_MS.slice(1), RECONNECT_DELAYS_MS.at(-1)!]) await vi.advanceTimersByTimeAsync(RELAY_ADDRESS_TIMEOUT_MS + delay);
    expect(posted).toHaveLength(RECONNECT_DELAYS_MS.length + 2);
    expect(stops).toEqual([]);
  });

  it('stops, saying why, when its address says it has a host but no window frames it', () => {
    const { stops, posted } = hosted(HOSTED, false);
    expect(posted).toEqual([]);
    expect(stops).toEqual([
      `This page's address has ${REALTIME_HOST_PARAM}, so it asks the page that frames it for the relay's address, but no page frames it. Open the game from its host, or without ${REALTIME_HOST_PARAM}.`,
    ]);
  });

  it('tells the window that frames it once when the game ends, with its winners', async () => {
    vi.useFakeTimers();
    const { posted, message, lastId, frame } = hosted(HOSTED, true, ended);
    message(address(lastId(), 'wss://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    joined(FakeSocket.opened[0], 1);
    frame(10);
    FakeSocket.opened[0].receive({ type: 'step', index: 0, step: right });
    frame(20);
    FakeSocket.opened[0].receive({ type: 'step', index: 1, step: still });
    frame(30);
    expect(posted.slice(1)).toEqual([{ source: REALTIME_BRIDGE_SOURCE, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, winners: [1] }]);
  });

  it('tells the window that frames it when the game ends in a draw, apart from an end nobody won', async () => {
    vi.useFakeTimers();
    const { posted, message, lastId, frame } = hosted(HOSTED, true, { ...shove, outcome: () => ({ draw: true }) });
    message(address(lastId(), 'wss://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    joined(FakeSocket.opened[0], 1);
    frame(10);
    expect(posted.slice(1)).toEqual([{ source: REALTIME_BRIDGE_SOURCE, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, draw: true }]);
  });

  it('tells the host the winners, not a draw, when the game\'s outcome leaves its draw key undefined', async () => {
    vi.useFakeTimers();
    const { posted, message, lastId, frame } = hosted(HOSTED, true, { ...shove, outcome: () => ({ winners: [1], draw: undefined }) as unknown as RealtimeOutcome });
    message(address(lastId(), 'wss://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    joined(FakeSocket.opened[0], 1);
    frame(10);
    expect(posted.slice(1)).toStrictEqual([{ source: REALTIME_BRIDGE_SOURCE, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, winners: [1] }]);
  });

  it('tells the host again after a new snapshot, as when the next match ends with the same winners', async () => {
    vi.useFakeTimers();
    const { posted, message, lastId, frame } = hosted(HOSTED, true, ended);
    message(address(lastId(), 'wss://relay.example/t-1'));
    await vi.advanceTimersByTimeAsync(0);
    joined(FakeSocket.opened[0], 1, [right]);
    frame(10);
    FakeSocket.opened[0].receive({ ...snapshot(1, [right]), match: { ...match, id: 'm-2' } });
    frame(20);
    const gameOver = { source: REALTIME_BRIDGE_SOURCE, type: 'game-over', version: REALTIME_PROTOCOL_VERSION, winners: [1] };
    expect(posted.slice(1)).toEqual([gameOver, gameOver]);
  });

  it('tells no window of the game\'s end when no host frames it', () => {
    const { posted, socket, frame } = hosted('https://games.example/g/index.html', true, ended);
    joined(socket(), 1, [right]);
    frame(10);
    expect(posted).toEqual([]);
  });

  it('opens the relay on its own host when its address has no host marker, even inside a frame', () => {
    const { posted } = hosted('https://games.example/g/index.html?seat=2');
    expect(posted).toEqual([]);
    expect(FakeSocket.opened.map((socket) => socket.url)).toEqual(['wss://games.example/__boardsmith/realtime']);
  });
});

describe('a real-time page draws the bar of the host that frames it (#2085)', () => {
  const HOSTED = `https://games.example/g/index.html?${REALTIME_HOST_PARAM}`;
  const fromHost = (data: Record<string, unknown>) => ({ source: REALTIME_BRIDGE_SOURCE, ...data });

  it('tells its host it draws the bar, hands on what the host sends, and sends the item the player picks', () => {
    const { posted, message } = fakeBrowser(HOSTED, true);
    const heard: unknown[] = [];
    const host = joinRealtimeHost((news) => heard.push(news))!;
    expect(posted).toEqual([{ source: REALTIME_BRIDGE_SOURCE, type: 'realtime_ready', version: REALTIME_PROTOCOL_VERSION, hostBar: true }]);

    const news = [
      fromHost({ type: 'host_chrome', items: ['home', 'leave'], connection: 'lost' }),
      fromHost({ type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 }),
      fromHost({ type: 'realtime_theme', scheme: 'dark' }),
    ];
    for (const sent of news) message(sent);
    message(fromHost({ type: 'relay-refused', requestId: 'relay-0', reason: 'no' }));
    message(fromHost({ type: 'host_chrome', items: [] }), {});
    expect(heard).toEqual(news);

    host.action('leave');
    expect(posted.at(-1)).toEqual({ source: REALTIME_BRIDGE_SOURCE, type: 'host_action', version: REALTIME_PROTOCOL_VERSION, action: 'leave' });
    host.stop();
    message(fromHost({ type: 'host_chrome', items: [] }));
    expect(heard).toHaveLength(3);
  });

  it('keeps what it had when the host sends something it cannot read, and says why', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { message } = fakeBrowser(HOSTED, true);
    const heard: unknown[] = [];
    joinRealtimeHost((news) => heard.push(news));
    message(fromHost({ type: 'host_chrome', items: ['navigate'] }));
    message(fromHost({ type: 'safe_area', top: -1, right: 0, bottom: 0, left: 0 }));
    expect(heard).toEqual([]);
    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('host_chrome'));
    error.mockRestore();
  });

  it('draws no host bar and says nothing on a page no host frames', () => {
    const { posted } = fakeBrowser('https://games.example/g/index.html', false);
    expect(joinRealtimeHost(() => {})).toBeNull();
    expect(posted).toEqual([]);
  });
});
