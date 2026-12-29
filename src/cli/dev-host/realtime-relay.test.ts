import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  playRealtime,
  RECONNECT_DELAYS_MS,
  startRealtime,
  type RealtimeGame,
  type RealtimeView,
} from '../../realtime/index.js';
import {
  REALTIME_PROTOCOL_VERSION,
  stateChecksum,
  type HeldState,
  type InputValue,
  type MatchIdentity,
  type RelayMessage,
  type StepRecord,
} from '../../realtime/protocol.js';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';
import { fakeBrowser, FakeSocket } from '../../realtime/fake-browser.test-helper.js';
import { createRealtimeRelay, describeDesync, type DesyncReport } from './realtime-relay.js';

type Message = RelayMessage<InputValue>;
type Relay = ReturnType<typeof createRealtimeRelay>;

const devMatch = (seats: number): MatchIdentity => ({ id: 'dev-match', seed: 'dev-seed', seats });
const playing = { paused: false, stepsPerSecond: 20 };

function relayOf(seats: number, desynced: (report: DesyncReport) => void = () => {}, match = devMatch(seats), supportsBots = false, recovers = true) {
  let reveal = 100;
  return createRealtimeRelay({ match, supportsBots, recovers, reveal: () => (reveal += 1), desynced });
}
const botRelayOf = (seats: number, desynced: (report: DesyncReport) => void = () => {}) => relayOf(seats, desynced, devMatch(seats), true);

const send = (value: unknown) => JSON.stringify(value);
const hello = (match: MatchIdentity | null = null, seat: number | null = null, held: HeldState | null = null) =>
  send({ type: 'hello', version: REALTIME_PROTOCOL_VERSION, match, seat, held });
const checksums = (from: number, values: number[], snapshot = 1) => send({ type: 'checksums', snapshot, from, checksums: values });
const stateMessage = (step: number, state: unknown) => send({ type: 'state', step, state });
const of = <Type extends Message['type']>(heard: Message[], type: Type) => heard.filter((message): message is Extract<Message, { type: Type }> => message.type === type);
const steps = (heard: Message[]) => of(heard, 'step').map((message) => message.step);

// A page connected to the relay, which has said hello unless told not to.
function enter(relay: Relay, greeting: string | null = hello()) {
  const heard: Message[] = [];
  const connection = relay.join((message) => heard.push(message));
  if (greeting !== null) connection.receive(greeting);
  return { heard, ...connection };
}

const snapshotOf = (heard: Message[]) => of(heard, 'snapshot').at(-1)!;
// The capture of the state after `step`, played from setup through steps that carried no input and relay numbers from 101.
const captureFromSetup = (step: number) => ({
  type: 'capture',
  step,
  base: { from: 'setup' },
  steps: Array.from({ length: step + 1 }, (_, index) => ({ inputs: {}, reveal: 101 + index })),
});
const heldCapture = (held: HeldState) => ({ type: 'capture', step: held.step, base: { from: 'held', ...held }, steps: [] });

describe('the dev relay', () => {
  it('seats each page in the lowest free seat, lets a page past the last seat watch, and sends each the match from setup', () => {
    const relay = relayOf(2);
    const pages = [enter(relay), enter(relay), enter(relay)];
    expect(pages.map((page) => page.heard)).toEqual(
      [1, 2, null].map((seat) => [
        { type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match: devMatch(2), seat, base: { from: 'setup' }, steps: [], status: playing },
      ]),
    );
  });

  it('frees a seat when its page leaves, for the next page to take', () => {
    const relay = relayOf(2);
    const first = enter(relay);
    enter(relay);
    first.leave();
    expect(snapshotOf(enter(relay).heard)).toMatchObject({ seat: 1 });
  });

  it('plays no step until a page has its snapshot, then one every 1000 / 20 ms', () => {
    const relay = relayOf(1);
    expect(relay.stepMs).toBeNull();
    const page = enter(relay, null);
    expect(relay.stepMs).toBeNull();
    expect(() => relay.tick()).toThrow('The relay plays no step while no page is in the match or the match is paused.');
    page.receive(hello());
    expect(relay.stepMs).toBe(50);
    page.leave();
    expect(relay.stepMs).toBeNull();
  });

  it('sends every page each step on its clock, with each seat\'s input for that step and a fresh relay number', () => {
    const relay = relayOf(2);
    const one = enter(relay);
    enter(relay);
    const watcher = enter(relay);
    one.receive(send({ type: 'input', step: 1, input: { move: 'down' } }));
    relay.tick();
    relay.tick();
    expect(of(watcher.heard, 'step')).toEqual([
      { type: 'step', index: 0, step: { inputs: {}, reveal: 101 } },
      { type: 'step', index: 1, step: { inputs: { 1: { move: 'down' } }, reveal: 102 } },
    ]);
    expect(of(one.heard, 'step')).toEqual(of(watcher.heard, 'step'));
  });

  it('never waits for a late input: one for a step already played applies at the next step', () => {
    const relay = relayOf(1);
    const page = enter(relay);
    relay.tick();
    relay.tick();
    page.receive(send({ type: 'input', step: 0, input: { move: 'left' } }));
    relay.tick();
    expect(steps(page.heard).map((step) => step.inputs)).toEqual([{}, {}, { 1: { move: 'left' } }]);
  });

  it('loses no input: a late one that lands on a step its seat already has an input for plays at the step after', () => {
    const relay = relayOf(1);
    const page = enter(relay);
    relay.tick();
    page.receive(send({ type: 'input', step: 0, input: { move: 'left', push: true } }));
    page.receive(send({ type: 'input', step: 1, input: { move: 'down' } }));
    relay.tick();
    relay.tick();
    expect(steps(page.heard).map((step) => step.inputs)).toEqual([{}, { 1: { move: 'left', push: true } }, { 1: { move: 'down' } }]);
  });

  it('drops the inputs a page left waiting when it leaves, so the next page in its seat does not play them', () => {
    const relay = relayOf(1);
    const leaving = enter(relay);
    leaving.receive(send({ type: 'input', step: 1, input: { move: 'down' } }));
    leaving.leave();
    const next = enter(relay);
    relay.tick();
    relay.tick();
    expect(steps(next.heard).map((step) => step.inputs)).toEqual([{}, {}]);
  });

  it('gives a page that joins late a snapshot from setup with every step played so far', () => {
    const relay = relayOf(2);
    const seat = enter(relay);
    seat.receive(send({ type: 'input', step: 0, input: { move: 'down' } }));
    relay.tick();
    expect(snapshotOf(enter(relay).heard)).toMatchObject({ seat: 2, base: { from: 'setup' }, steps: [{ inputs: { 1: { move: 'down' } }, reveal: 101 }] });
  });

  it('gives a page that reconnects holding an agreed state its seat back and only the steps after that state', () => {
    const relay = relayOf(2);
    const leaving = enter(relay);
    const staying = enter(relay);
    relay.tick();
    relay.tick();
    leaving.receive(checksums(0, [11, 22]));
    staying.receive(checksums(0, [11]));
    leaving.leave();
    relay.tick();
    const back = enter(relay, hello(devMatch(2), 1, { step: 0, checksum: 11 }));
    expect(snapshotOf(back.heard)).toEqual({
      type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match: devMatch(2), seat: 1,
      base: { from: 'held', step: 0, checksum: 11 }, steps: [{ inputs: {}, reveal: 102 }, { inputs: {}, reveal: 103 }], status: playing,
    });
    back.receive(checksums(1, [22, 33]));
  });

  it('sends a page that reconnects holding a state the others do not agree on the match from setup instead', () => {
    const relay = relayOf(2);
    const staying = enter(relay);
    relay.tick();
    staying.receive(checksums(0, [11]));
    const back = enter(relay, hello(devMatch(2), 2, { step: 0, checksum: 99 }));
    expect(snapshotOf(back.heard)).toMatchObject({ seat: 2, base: { from: 'setup' }, steps: [{ inputs: {}, reveal: 101 }] });
  });

  it('gives a page that reconnects its seat back while the relay has not yet seen its old connection close, telling the old one', () => {
    const relay = relayOf(2);
    const stale = enter(relay);
    enter(relay);
    relay.tick();
    stale.receive(checksums(0, [11]));
    const back = enter(relay, hello(devMatch(2), 1, { step: 0, checksum: 11 }));
    expect(snapshotOf(back.heard)).toMatchObject({ seat: 1, base: { from: 'held', step: 0, checksum: 11 } });
    expect(stale.heard.at(-1)).toEqual({ type: 'refused', reason: 'This page\'s seat 1 was taken over by a page that came back holding it. Reload the page to join again.' });
    expect(() => stale.receive(send({ type: 'input', step: 1, input: { move: 'down' } }))).toThrow('This page\'s seat was taken over by another page, so the relay takes nothing more from it.');
    relay.tick();
    expect(of(stale.heard, 'step')).toHaveLength(1);
  });

  it('refuses a page that holds another match once this relay is playing its own', () => {
    const relay = relayOf(1);
    enter(relay);
    const other = enter(relay, hello({ id: 'old', seed: 'x', seats: 1 }, 1, { step: 4, checksum: 1 }));
    expect(other.heard).toEqual([{ type: 'refused', reason: 'This page holds match old, but the relay now plays match dev-match. Reload the page to join it.' }]);
  });

  it('refuses, saying why, a page whose first message is not a hello it can read', () => {
    const relay = relayOf(1);
    const silent = enter(relay, null);
    expect(() => silent.receive(send({ type: 'input', step: 0, input: {} }))).toThrow('A page\'s first message to the relay is its hello, got {"type":"input","step":0,"input":{}}.');
    expect(silent.heard).toEqual([{ type: 'refused', reason: 'A page\'s first message to the relay is its hello, got {"type":"input","step":0,"input":{}}.' }]);
    const older = enter(relay, null);
    expect(() => older.receive(send({ type: 'hello', version: 0 }))).toThrow(`The relay takes real-time protocol version ${REALTIME_PROTOCOL_VERSION}, got a "hello" message for version 0.`);
    expect(of(older.heard, 'refused')).toEqual([{ type: 'refused', reason: expect.stringContaining('come from different BoardSmith versions') }]);
  });

  it('refuses input it cannot place, saying why', () => {
    const relay = relayOf(1);
    const seat = enter(relay);
    const watcher = enter(relay);
    expect(() => watcher.receive(send({ type: 'input', step: 0, input: {} }))).toThrow('This page watches without a seat, so the relay takes no input from it.');
    expect(() => seat.receive('{')).toThrow('The relay takes JSON messages, got "{".');
    expect(() => seat.receive(hello())).toThrow('This page already said hello on this connection.');
    expect(() => seat.receive(send({ type: 'input', step: 3, input: {} }))).toThrow(
      'This page sent an input for step 3, but the relay takes inputs only up to step 2, 2 steps past the next one it plays (step 0).',
    );
    seat.receive(send({ type: 'input', step: 1, input: {} }));
    seat.receive(send({ type: 'input', step: 1, input: {} }));
    expect(() => seat.receive(send({ type: 'input', step: 1, input: {} }))).toThrow(
      'This page already has an input waiting for every step up to step 2, so it is sending more than one a step.',
    );
  });
});

describe('the dev relay\'s pause and speed', () => {
  it('pauses, resumes and changes speed for any seated page, telling every page its new status', () => {
    const relay = relayOf(2);
    const one = enter(relay);
    const watcher = enter(relay, hello());
    enter(relay);
    one.receive(send({ type: 'control', command: 'pause' }));
    expect(relay.stepMs).toBeNull();
    one.receive(send({ type: 'control', command: 'pause' }));
    one.receive(send({ type: 'control', command: 'speed', stepsPerSecond: 40 }));
    one.receive(send({ type: 'control', command: 'resume' }));
    expect(relay.stepMs).toBe(25);
    expect(of(watcher.heard, 'status').map((message) => message.status)).toEqual([
      { paused: true, stepsPerSecond: 20 },
      { paused: true, stepsPerSecond: 40 },
      { paused: false, stepsPerSecond: 40 },
    ]);
    expect(snapshotOf(enter(relay).heard).status).toEqual({ paused: false, stepsPerSecond: 40 });
  });

  it('takes no command from a page that only watches', () => {
    const relay = relayOf(1);
    enter(relay);
    const watcher = enter(relay);
    expect(() => watcher.receive(send({ type: 'control', command: 'pause' }))).toThrow(
      'This page watches without a seat, so it cannot pause the match or change its speed.',
    );
  });
});

describe('the dev relay checking that pages agree', () => {
  const honest = [{ x: 0 }, { x: 1 }, { x: 2 }];
  const drifted = { x: 9 };
  const sum = stateChecksum;

  function disagreeing(match = devMatch(2)) {
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report), match);
    const [one, two, watcher] = [enter(relay), enter(relay), enter(relay)];
    relay.tick();
    relay.tick();
    one.receive(checksums(0, [sum(honest[0]), sum(honest[1])]));
    watcher.receive(checksums(0, [sum(honest[0])]));
    two.receive(checksums(0, [sum(honest[0]), sum(drifted)]));
    return { relay, reports, one, two, watcher };
  }

  it('takes checksums from seated and watching pages alike, and asks nothing while they agree', () => {
    const relay = relayOf(1, () => {
      throw new Error('No desync here.');
    });
    const [seat, watcher] = [enter(relay), enter(relay)];
    relay.tick();
    seat.receive(checksums(0, [5]));
    watcher.receive(checksums(0, [5]));
    expect([...of(seat.heard, 'capture'), ...of(watcher.heard, 'capture')]).toEqual([]);
  });

  it('pauses and asks each page that played the first step pages disagree on for its state after it', () => {
    const { relay, one, two, watcher } = disagreeing();
    expect([one, two, watcher].map((page) => of(page.heard, 'capture'))).toEqual([[captureFromSetup(1)], [captureFromSetup(1)], []]);
    expect(of(watcher.heard, 'status')).toEqual([{ type: 'status', status: { paused: true, stepsPerSecond: 20 } }]);
    expect(relay.stepMs).toBeNull();
  });

  it('once every page asked answers, reports the input log through that step and each page\'s state', () => {
    const { reports, one, two } = disagreeing();
    one.receive(stateMessage(1, honest[1]));
    expect(reports).toEqual([]);
    two.receive(stateMessage(1, drifted));
    expect(reports).toEqual([
      {
        seed: 'dev-seed',
        seats: 2,
        steps: [{ inputs: {}, reveal: 101 }, { inputs: {}, reveal: 102 }],
        step: 1,
        pages: [
          { page: 1, seat: 1, checksum: sum(honest[1]), state: honest[1] },
          { page: 2, seat: 2, checksum: sum(drifted), state: drifted },
        ],
      },
    ]);
  });

  it('names the scenario a match started from in its report, so playing the report again starts there too', () => {
    const { reports, one, two } = disagreeing({ ...devMatch(2), scenario: 'Lava' });
    one.receive(stateMessage(1, honest[1]));
    two.receive(stateMessage(1, drifted));
    expect(reports[0]).toMatchObject({ seed: 'dev-seed', seats: 2, scenario: 'Lava' });
  });

  it('puts a page that disagrees back in step with the agreed state, resumes, and keeps comparing', () => {
    const { relay, reports, one, two, watcher } = disagreeing();
    one.receive(stateMessage(1, honest[1]));
    two.receive(stateMessage(1, drifted));
    expect(snapshotOf(two.heard)).toEqual({
      type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match: devMatch(2), seat: 2,
      base: { from: 'state', step: 1, checksum: sum(honest[1]), state: honest[1] }, steps: [], status: playing,
    });
    expect(of(one.heard, 'snapshot')).toHaveLength(1);
    expect(of(watcher.heard, 'status').at(-1)).toEqual({ type: 'status', status: playing });
    relay.tick();
    // Sent before the page installed the repair, so dropped.
    two.receive(checksums(2, [sum(drifted)], 1));
    two.receive(checksums(2, [sum(honest[2])], 2));
    one.receive(checksums(2, [sum(honest[2])]));
    expect(reports).toHaveLength(1);
    watcher.receive(checksums(1, [sum(honest[1]), sum(drifted)]));
    expect(of(watcher.heard, 'capture')).toEqual([captureFromSetup(2)]);
  });

  it('reports a page that leaves before answering as sending no state, and repairs from the pages that did', () => {
    const { reports, one, two } = disagreeing();
    two.leave();
    one.receive(stateMessage(1, honest[1]));
    expect(reports.map((report) => report.pages)).toEqual([
      [
        { page: 1, seat: 1, checksum: sum(honest[1]), state: honest[1] },
        { page: 2, seat: 2, checksum: sum(drifted), missing: 'it left before sending its state' },
      ],
    ]);
  });

  it('reports, rather than refuses, a state played again that is not plain JSON, since that is what a desync looks like', () => {
    const { reports, one, two } = disagreeing();
    one.receive(stateMessage(1, honest[1]));
    two.receive(stateMessage(1, { x: 1.5 }));
    expect(reports[0].pages[1]).toEqual({ page: 2, seat: 2, checksum: sum(drifted), missing: expect.stringMatching(/^its state after playing the steps again cannot be compared: .* but state\.x is 1\.5$/) });
    expect(snapshotOf(two.heard).base).toMatchObject({ from: 'state', state: honest[1] });
  });

  it('resumes and compares no more when no page played the steps again to the state it held, since none can repair the rest', () => {
    const { relay, reports, one, two, watcher } = disagreeing();
    one.leave();
    two.receive(stateMessage(1, { x: 3 }));
    expect(reports).toHaveLength(1);
    expect(describeDesync(reports[0])).toContain('so the relay could not put the pages back in step and compares them no more.');
    expect(relay.stepMs).toBe(50);
    relay.tick();
    watcher.receive(checksums(1, [1, 2]));
    expect(of(watcher.heard, 'capture')).toEqual([]);
  });

  it('holds one checksum per step however many pages send it, and none once it compares no more', () => {
    const { relay, one, two, watcher } = disagreeing();
    one.leave();
    two.receive(stateMessage(1, { x: 3 }));
    expect(relay.checksumsHeld).toBe(0);
    relay.tick();
    watcher.receive(checksums(1, [1, 2]));
    expect(relay.checksumsHeld).toBe(0);
  });

  it('compares no page against a checksum only a page that has left sent, so the pages that stayed are not blamed', () => {
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report));
    const [leaving, staying] = [enter(relay), enter(relay)];
    relay.tick();
    relay.tick();
    leaving.receive(checksums(0, [1, 2]));
    leaving.leave();
    staying.receive(checksums(0, [1, 3]));
    expect(of(staying.heard, 'capture')).toEqual([]);
    expect(relay.stepMs).toBe(50);
    const late = enter(relay);
    late.receive(checksums(0, [1, 2]));
    expect(of(late.heard, 'capture')).toEqual([captureFromSetup(1)]);
    expect(reports).toEqual([]);
  });

  it('keeps one checksum per step for a match its pages agree on, not one for each page', () => {
    const relay = relayOf(2);
    const pages = [enter(relay), enter(relay), enter(relay)];
    for (let step = 0; step < 50; step += 1) relay.tick();
    const agreed = Array.from({ length: 50 }, (_, step) => step);
    for (const page of pages) page.receive(checksums(0, agreed));
    expect(relay.checksumsHeld).toBe(50);
  });

  it('asks a repaired page for no state from before the state it was repaired with, which it no longer holds', () => {
    const { relay, one, two } = disagreeing();
    one.receive(stateMessage(1, honest[1]));
    two.receive(stateMessage(1, drifted));
    const late = enter(relay);
    late.receive(checksums(0, [sum(drifted)]));
    expect(of(late.heard, 'capture')).toEqual([captureFromSetup(0)]);
    expect(of(one.heard, 'capture').at(-1)).toEqual(captureFromSetup(0));
    expect(of(two.heard, 'capture')).toEqual([captureFromSetup(1)]);
  });

  it('compares, once the repair is done, the checksums pages sent while it was paused', () => {
    const relay = relayOf(2);
    const [one, two, watcher] = [enter(relay), enter(relay), enter(relay)];
    relay.tick();
    relay.tick();
    relay.tick();
    one.receive(checksums(0, [sum(honest[0]), sum(honest[1]), sum(honest[2])]));
    two.receive(checksums(0, [sum(honest[0]), sum(drifted)]));
    watcher.receive(checksums(0, [sum(honest[0]), sum(honest[1]), sum(drifted)]));
    expect(of(watcher.heard, 'capture')).toEqual([]);
    one.receive(stateMessage(1, honest[1]));
    two.receive(stateMessage(1, drifted));
    expect(of(one.heard, 'capture').at(-1)).toEqual(captureFromSetup(2));
    expect(of(watcher.heard, 'capture')).toEqual([captureFromSetup(2)]);
  });

  it('compares a page that came back during the repair only on the steps it sent checksums for', () => {
    const relay = relayOf(2);
    const [one, two, watcher] = [enter(relay), enter(relay), enter(relay)];
    relay.tick();
    relay.tick();
    relay.tick();
    one.receive(checksums(0, [sum(honest[0]), sum(honest[1]), sum(honest[2])]));
    watcher.receive(checksums(0, [sum(honest[0]), sum(honest[1]), sum(honest[2])]));
    two.receive(checksums(0, [sum(honest[0]), sum(drifted)]));
    watcher.leave();
    const back = enter(relay, hello(devMatch(2), null, { step: 2, checksum: sum(honest[2]) }));
    one.receive(stateMessage(1, honest[1]));
    two.receive(stateMessage(1, drifted));
    expect([...of(one.heard, 'capture'), ...of(back.heard, 'capture')]).toEqual([captureFromSetup(1)]);
  });

  it('refuses checksums and states it cannot place, saying why', () => {
    const { one, watcher } = disagreeing();
    expect(() => one.receive(checksums(1, [5]))).toThrow('This page sent checksums from step 1, but its next checksum is for step 2.');
    expect(() => one.receive(checksums(2, [5], 2))).toThrow('This page sent checksums after snapshot 2, but the relay has sent it 1 on this connection.');
    expect(() => watcher.receive(checksums(1, [5, 6]))).toThrow('This page sent a checksum for step 2, but the relay has played only up to step 1.');
    expect(() => watcher.receive(stateMessage(1, {}))).toThrow('The relay did not ask this page for its state after step 1.');
  });
});

describe('a restarted dev relay', () => {
  const returning = { id: 'before-restart', seed: 'old-seed', seats: 3 };
  const at = (step: number, state: unknown): HeldState => ({ step, checksum: stateChecksum(state) });

  it('waits for every connected page\'s hello, then asks the page whose state most pages hold for it', () => {
    const relay = relayOf(2);
    const pages = [enter(relay, null), enter(relay, null), enter(relay, null), enter(relay, null)];
    pages[0].receive(hello(returning, 1, at(7, { x: 1 })));
    pages[1].receive(hello(returning, 2, at(9, { x: 2 })));
    pages[2].receive(hello(returning, 3, at(9, { x: 2 })));
    expect(pages.flatMap((page) => page.heard)).toEqual([]);
    pages[3].receive(hello());
    expect(pages.map((page) => page.heard)).toEqual([[], [heldCapture(at(9, { x: 2 }))], [], []]);
    expect(relay.stepMs).toBeNull();
  });

  it('breaks a tie toward the page that joined first', () => {
    const relay = relayOf(2);
    const [first, second] = [enter(relay, null), enter(relay, null)];
    second.receive(hello(returning, 2, at(9, { x: 2 })));
    first.receive(hello(returning, 1, at(7, { x: 1 })));
    expect(first.heard).toEqual([heldCapture(at(7, { x: 1 }))]);
  });

  it('plays the returning match on from that state: pages holding it keep theirs, the rest take it, and steps go on after it', () => {
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report));
    const pages = [enter(relay, null), enter(relay, null), enter(relay, null)];
    pages[0].receive(hello(returning, 2, at(9, { x: 2 })));
    pages[1].receive(hello(returning, 1, at(7, { x: 1 })));
    pages[2].receive(hello());
    pages[0].receive(stateMessage(9, { x: 2 }));
    const status = { paused: false, stepsPerSecond: 20 };
    const snapshot = { type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match: returning, steps: [], status };
    expect(pages.map((page) => page.heard.at(-1))).toEqual([
      { ...snapshot, seat: 2, base: { from: 'held', ...at(9, { x: 2 }) } },
      { ...snapshot, seat: 1, base: { from: 'state', ...at(9, { x: 2 }), state: { x: 2 } } },
      { ...snapshot, seat: 3, base: { from: 'state', ...at(9, { x: 2 }), state: { x: 2 } } },
    ]);
    relay.tick();
    expect(pages[2].heard.at(-1)).toEqual({ type: 'step', index: 10, step: { inputs: {}, reveal: 101 } });
    pages[0].receive(checksums(10, [1]));
    pages[1].receive(checksums(10, [2]));
    expect(of(pages[1].heard, 'capture')).toEqual([
      { type: 'capture', step: 10, base: { from: 'state', ...at(9, { x: 2 }), state: { x: 2 } }, steps: [{ inputs: {}, reveal: 101 }] },
    ]);
    pages[0].receive(stateMessage(10, { x: 3 }));
    pages[1].receive(stateMessage(10, { x: 4 }));
    expect(reports[0]).toMatchObject({ seed: 'old-seed', seats: 3, base: { step: 9, state: { x: 2 } }, steps: [{ inputs: {}, reveal: 101 }], step: 10 });
  });

  it('passes over a page whose state is not the one it claimed, asking the next', () => {
    const relay = relayOf(2);
    const [first, second] = [enter(relay, null), enter(relay, null)];
    first.receive(hello(returning, 1, at(7, { x: 1 })));
    second.receive(hello(returning, 2, at(5, { x: 0 })));
    expect(() => first.receive(stateMessage(7, { x: 'not it' }))).toThrow(
      `Page 1 came back holding a state the relay cannot recover the match from: its state after step 7 has checksum ${stateChecksum({ x: 'not it' })}, not the ${stateChecksum({ x: 1 })} it claims.`,
    );
    expect(second.heard).toEqual([heldCapture(at(5, { x: 0 }))]);
  });

  it('seats the pages that held a seat before pages that come fresh, whatever order they joined in', () => {
    const relay = relayOf(2);
    const [fresh, back] = [enter(relay, null), enter(relay, null)];
    back.receive(hello(returning, 1, at(7, { x: 1 })));
    fresh.receive(hello());
    back.receive(stateMessage(7, { x: 1 }));
    expect([snapshotOf(back.heard).seat, snapshotOf(fresh.heard).seat]).toEqual([1, 2]);
    expect(of(fresh.heard, 'refused')).toEqual([]);
  });

  it('keeps the bot seats the returning match has, and says which it had to drop', () => {
    const relay = botRelayOf(4);
    relay.setBots([2, 4]);
    const back = enter(relay, null);
    back.receive(hello(returning, 1, at(7, { x: 1 })));
    expect(() => back.receive(stateMessage(7, { x: 1 }))).toThrow(
      'The relay recovered match before-restart, which has 3 seats, so bot seat 4 does not fit it and is left to the players.',
    );
    expect(snapshotOf(back.heard)).toMatchObject({ match: returning, seat: 1 });
    relay.tick();
    expect(back.heard.at(-1)).toEqual({ type: 'step', index: 8, step: { inputs: {}, bots: [2], reveal: 101 } });
  });

  it('plays its own match from setup when the pages that held another all leave', () => {
    const relay = relayOf(2);
    const [holder, fresh] = [enter(relay, null), enter(relay, null)];
    holder.receive(hello(returning, 1, at(7, { x: 1 })));
    fresh.receive(hello());
    holder.leave();
    expect(snapshotOf(fresh.heard)).toMatchObject({ match: devMatch(2), seat: 1, base: { from: 'setup' } });
  });
});

describe('a dev relay that New game started in place of another', () => {
  const replaced = { id: 'replaced', seed: 'old-seed', seats: 2 };

  it('refuses a page that comes back holding the replaced match, rather than recovering it', () => {
    const relay = relayOf(2, () => {}, devMatch(2), false, false);
    const back = enter(relay, hello(replaced, 1, { step: 4, checksum: 1 }));
    expect(back.heard).toEqual([
      { type: 'refused', reason: 'This page holds match replaced, but the relay now plays match dev-match. Reload the page to join it.' },
    ]);
    const fresh = enter(relay);
    expect(snapshotOf(fresh.heard)).toMatchObject({ match: devMatch(2), seat: 1, base: { from: 'setup' } });
  });

  it('keeps a held seat for the page that names it, giving other pages the seats around it', () => {
    const relay = relayOf(3);
    relay.holdSeats([1]);
    const [watcherFirst, holder] = [enter(relay), relay.join(() => {}, 1)];
    holder.receive(hello());
    expect(snapshotOf(watcherFirst.heard).seat).toBe(2);
    expect(of(watcherFirst.heard, 'refused')).toEqual([]);
    const third = enter(relay);
    expect(snapshotOf(third.heard).seat).toBe(3);
  });

  it('lets a held seat go once its page takes it, so the seat is free again when that page leaves', () => {
    const relay = relayOf(2);
    relay.holdSeats([1]);
    const holder = relay.join(() => {}, 1);
    holder.receive(hello());
    holder.leave();
    expect(snapshotOf(enter(relay).heard).seat).toBe(1);
  });

  it('ends its match for every page, telling each to reload', () => {
    const relay = relayOf(2);
    const [one, watcher] = [enter(relay), enter(relay, null)];
    relay.end('New game started a new match. Reload the page to join it.');
    const ended = { type: 'refused', reason: 'New game started a new match. Reload the page to join it.' };
    expect(one.heard.at(-1)).toEqual(ended);
    expect(watcher.heard).toEqual([ended]);
    expect(relay.stepMs).toBeNull();
  });
});

describe('describeDesync', () => {
  const report = (pages: DesyncReport['pages']): DesyncReport => ({ seed: 's', seats: 3, steps: [], step: 4, pages });

  it('names the pages that agree, where each other page first differs from them, and whose state repaired the rest', () => {
    const text = describeDesync(
      report([
        { page: 1, seat: 1, checksum: stateChecksum({ x: 1, y: [1, 2] }), state: { x: 1, y: [1, 2] } },
        { page: 2, seat: 2, checksum: stateChecksum({ x: 1, y: [1, 3] }), state: { x: 1, y: [1, 3] } },
        { page: 3, seat: null, checksum: stateChecksum({ x: 1, y: [1, 2] }), state: { x: 1, y: [1, 2] } },
      ]),
    );
    expect(text).toBe(
      [
        'Pages disagree after step 4.',
        '  Page 1 (seat 1) and page 3 (watching) agree.',
        '  Page 2 (seat 2) first differs at state.y[1]: 3 there, 2 on page 1.',
        '  The relay put every other page back in step with page 1 (seat 1)\'s state.',
      ].join('\n'),
    );
  });

  it('names a page that sent no state, whichever side it was on', () => {
    const text = describeDesync(
      report([
        { page: 1, seat: 1, checksum: stateChecksum({ x: 1 }), state: { x: 1 } },
        { page: 2, seat: 2, checksum: stateChecksum({ x: 1 }), state: { x: 1 } },
        { page: 3, seat: 3, checksum: 9, missing: 'it left before sending its state' },
      ]),
    );
    expect(text.split('\n').slice(0, 3)).toEqual([
      'Pages disagree after step 4.',
      '  Page 1 (seat 1) and page 2 (seat 2) agree.',
      '  Page 3 (seat 3) sent no state to compare: it left before sending its state.',
    ]);
  });

  it('breaks a tie toward the page that joined first, and says when a page played its own steps to a different state', () => {
    const text = describeDesync(
      report([
        { page: 2, seat: 2, checksum: 7, state: { x: 1 } },
        { page: 5, seat: 1, checksum: 8, state: { x: 1 } },
      ]),
    );
    expect(text).toBe(
      [
        'Pages disagree after step 4.',
        '  Page 2 (seat 2) played the steps again to a different state than it had live, so its game is not deterministic on that page: look for a clock, Math.random, or a state changed in place.',
        '  Page 5 (seat 1) played the steps again to a different state than it had live, so its game is not deterministic on that page: look for a clock, Math.random, or a state changed in place.',
        '  No page played the steps again to the state it held, so the relay could not put the pages back in step and compares them no more.',
      ].join('\n'),
    );
  });
});

describe('the dev relay\'s bots', () => {
  const down = send({ type: 'input', step: 1, input: { move: 'down' } });

  it('names every bot seat on each step, in seat order, and leaves the list out of a step no bot plays', () => {
    const relay = botRelayOf(3);
    const page = enter(relay);
    relay.tick();
    relay.setBots([3, 2]);
    relay.tick();
    expect(steps(page.heard)).toEqual([{ inputs: {}, reveal: 101 }, { inputs: {}, bots: [2, 3], reveal: 102 }]);
  });

  it('hands a seat to its bot and back only at a step boundary, dropping the inputs its page had waiting', () => {
    const relay = botRelayOf(1);
    const page = enter(relay);
    page.receive(down);
    relay.setBots([1]);
    relay.tick();
    relay.tick();
    page.receive(send({ type: 'input', step: 2, input: { move: 'left' } }));
    relay.setBots([]);
    relay.tick();
    page.receive(send({ type: 'input', step: 4, input: { move: 'right' } }));
    relay.tick();
    relay.tick();
    expect(steps(page.heard)).toEqual([
      { inputs: {}, bots: [1], reveal: 101 },
      { inputs: {}, bots: [1], reveal: 102 },
      { inputs: {}, reveal: 103 },
      { inputs: {}, reveal: 104 },
      { inputs: { 1: { move: 'right' } }, reveal: 105 },
    ]);
  });

  it('never hands an idle seat to a bot: a seat whose page sends nothing stays its own', () => {
    const relay = botRelayOf(2);
    enter(relay);
    const watcher = enter(relay);
    for (let step = 0; step < 5; step += 1) relay.tick();
    expect(steps(watcher.heard).every((step) => !('bots' in step))).toBe(true);
  });

  it('keeps a bot seat from pages: a new page takes the next seat, and one claiming the bot seat watches', () => {
    const relay = botRelayOf(2);
    relay.setBots([1]);
    expect(snapshotOf(enter(relay).heard)).toMatchObject({ seat: 2 });
    expect(snapshotOf(enter(relay, hello(devMatch(2), 1, null)).heard)).toMatchObject({ seat: null });
  });

  it('leaves a page in the seat its bot plays, so no page claiming that seat can push it out', () => {
    const relay = botRelayOf(1);
    const holder = enter(relay);
    relay.setBots([1]);
    const claimant = enter(relay, hello(devMatch(1), 1, null));
    expect(snapshotOf(claimant.heard)).toMatchObject({ seat: null });
    expect(of(holder.heard, 'refused')).toEqual([]);
    relay.setBots([]);
    holder.receive(down);
    relay.tick();
    relay.tick();
    expect(steps(holder.heard).at(-1)).toEqual({ inputs: { 1: { move: 'down' } }, reveal: 102 });
  });

  it('takes bot seats only from its host, never from a page', () => {
    const relay = botRelayOf(2);
    const page = enter(relay);
    expect(() => page.receive(send({ type: 'bots', seats: [2] }))).toThrow(/^The relay takes "hello", "input", "checksums", "state" and "control" messages/);
  });

  it('refuses bot seats it cannot play, saying why', () => {
    expect(() => relayOf(2).setBots([1])).toThrow('This game defines no botInput, so no seat can be given to a bot.');
    expect(() => relayOf(2).setBots([])).not.toThrow();
    const relay = botRelayOf(2);
    for (const seats of [[3], [0], [1.5], [1, 1]]) {
      expect(() => relay.setBots(seats), JSON.stringify(seats)).toThrow(`Bot seats must be seats from 1 to 2, each once, got ${JSON.stringify(seats)}.`);
    }
  });
});

describe('pages on the dev relay', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Plugs a page's socket into a relay, as the dev host does, and opens it so the page says hello.
  function plug(relay: Relay, socket: FakeSocket) {
    const connection = relay.join((message) => socket.receive(message));
    socket.open();
    const delivered: unknown[] = [];
    const deliver = () => {
      for (const sent of socket.sent.splice(0)) {
        delivered.push(sent);
        connection.receive(JSON.stringify(sent));
      }
    };
    deliver();
    return { socket, deliver, delivered, leave: connection.leave };
  }

  // Wrongly scores a point for pawn 2 on the step pawn 1 reaches row 3.
  const drifting: RealtimeGame<ShoveState, ShoveInput> = {
    ...shove,
    step: (state, step) => {
      const next = shove.step(state, step);
      return next.pawns[0].y !== 3 || state.pawns[0].y === 3 ? next : { ...next, pawns: [next.pawns[0], { ...next.pawns[1], score: next.pawns[1].score + 1 }] };
    },
  };

  function pageOf(browser: ReturnType<typeof fakeBrowser>, relay: Relay, game: RealtimeGame<ShoveState, ShoveInput>, input: ShoveInput) {
    const views: RealtimeView<ShoveState>[] = [];
    startRealtime({ game, host: null, readInput: () => input, draw: (view) => views.push(view), stopped: (error) => { throw error; } });
    return { views, ...plug(relay, browser.socket()) };
  }

  it('each draw the state the relay\'s own steps play to, with each seat moving its own pawn', () => {
    const browser = fakeBrowser();
    const relay = relayOf(2);
    const pages = [pageOf(browser, relay, shove, { move: 'down' }), pageOf(browser, relay, shove, { move: 'right' })];
    const watcher = enter(relay);
    for (let step = 0; step < 6; step += 1) {
      relay.tick();
      pages.forEach((page) => page.deliver());
    }
    browser.frame(1000);
    // The relay carries inputs without reading them; these came from shove pages.
    const expected = playRealtime(shove, { seed: 'dev-seed', seats: 2, steps: steps(watcher.heard) as StepRecord<ShoveInput>[] });
    expect(pages.map((page) => page.views.at(-1)!.current)).toEqual([expected, expected]);
    expect(expected.pawns.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 0, y: 4 }, { x: 6, y: 0 }]);
  });

  it('find where two pages split, save a report that plays offline to the honest state, and put the split page back in step', () => {
    const browser = fakeBrowser();
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report));
    const pages = [pageOf(browser, relay, shove, { move: 'down' }), pageOf(browser, relay, drifting, { move: 'down' })];
    const watcher = enter(relay);
    const exchange = (now: number) => {
      browser.frame(now);
      pages.forEach((page) => page.deliver());
      pages.forEach((page) => page.deliver());
    };
    for (let step = 0; step < 8 && reports.length === 0; step += 1) {
      relay.tick();
      exchange(step * 50);
    }
    expect(reports).toHaveLength(1);
    const [report] = reports;
    const honest = playRealtime(shove, report);
    expect(report.pages.map((page) => ('state' in page ? page.state : page.missing))).toEqual([honest, playRealtime(drifting, report)]);
    expect(honest.pawns[0].y).toBe(3);
    expect(describeDesync(report)).toContain('Page 2 (seat 2) first differs at state.pawns[1].score: 1 there, 0 on page 1.');
    for (let step = 0; step < 3; step += 1) {
      relay.tick();
      exchange(1000 + step * 50);
    }
    const expected = playRealtime(shove, { seed: 'dev-seed', seats: 2, steps: steps(watcher.heard) as StepRecord<ShoveInput>[] });
    expect(pages.map((page) => page.views.at(-1)!.current)).toEqual([expected, expected]);
    expect(reports).toHaveLength(1);
  });

  // The step pawn 1 first reaches row 3 on, where `drifting` first scores the wrong point.
  const driftStep = (played: StepRecord<ShoveInput>[]) =>
    played.findIndex((_, index) => playRealtime(shove, { seed: 'dev-seed', seats: 2, steps: played.slice(0, index + 1) }).pawns[0].y === 3);

  // What the report says each page played to: the honest state for an honest page, the drifted one for the drifting page.
  function expectReported(report: DesyncReport, drifted: number) {
    const states = report.pages.map((page) => ('state' in page ? page.state : page.missing));
    const expected = report.pages.map((page) => playRealtime(page.page === drifted ? drifting : shove, report));
    expect(states).toEqual(expected);
    expect(report.pages.map((page) => page.checksum)).toEqual(expected.map((state) => stateChecksum(state)));
    expect(new Set(expected.map((state) => stateChecksum(state))).size).toBe(2);
  }

  it('find an old step a late joiner disagrees on, though no page keeps the steps, and report it', () => {
    const browser = fakeBrowser();
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report));
    const pages = [pageOf(browser, relay, shove, { move: 'down' }), pageOf(browser, relay, shove, { move: 'right' })];
    const watcher = enter(relay);
    for (let step = 0; step < 12; step += 1) {
      relay.tick();
      browser.frame(step * 50);
      pages.forEach((page) => page.deliver());
    }
    const late = pageOf(browser, relay, drifting, {});
    browser.frame(1000);
    late.deliver();
    expect(reports).toEqual([]);
    [...pages, late].forEach((page) => page.deliver());
    expect(reports).toHaveLength(1);
    const played = steps(watcher.heard) as StepRecord<ShoveInput>[];
    expect(reports[0].step).toBe(driftStep(played));
    expect(reports[0].steps).toEqual(played.slice(0, reports[0].step + 1));
    expectReported(reports[0], 4);
  });

  it('find an old step a page that lags far behind disagrees on, and report it', () => {
    const browser = fakeBrowser();
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report));
    const pages = [pageOf(browser, relay, shove, { move: 'down' }), pageOf(browser, relay, shove, { move: 'right' })];
    const lagging = pageOf(browser, relay, drifting, {});
    const watcher = enter(relay);
    for (let step = 0; step < 12; step += 1) {
      relay.tick();
      browser.frame(step * 50);
      pages.forEach((page) => page.deliver());
    }
    expect(reports).toEqual([]);
    lagging.deliver();
    [...pages, lagging].forEach((page) => page.deliver());
    expect(reports).toHaveLength(1);
    expect(reports[0].step).toBe(driftStep(steps(watcher.heard) as StepRecord<ShoveInput>[]));
    expectReported(reports[0], 3);
  });

  // Each bot walks its pawn down to row 4, then right.
  const walking: RealtimeGame<ShoveState, ShoveInput> = {
    ...shove,
    botInput: (state, { seat }) => ({ move: state.pawns[seat - 1].y < 4 ? 'down' : 'right' }),
  };
  const driftingWalker: RealtimeGame<ShoveState, ShoveInput> = { ...drifting, botInput: walking.botInput };

  it('play a seat its bot takes over and hands back alike, a page that joins late, reconnects or is captured included', () => {
    vi.useFakeTimers();
    const browser = fakeBrowser();
    const reports: DesyncReport[] = [];
    const relay = botRelayOf(2, (report) => reports.push(report));
    const human = pageOf(browser, relay, walking, { move: 'down' });
    const handedOver = pageOf(browser, relay, driftingWalker, { move: 'up' });
    const watcher = enter(relay);
    const inputsSent = () => handedOver.delivered.filter((message) => (message as { type: string }).type === 'input').length;
    let now = 0;
    const play = (count: number, pages: Array<{ deliver(): void }>) => {
      for (let step = 0; step < count; step += 1) {
        relay.tick();
        browser.frame((now += 50));
        pages.forEach((page) => page.deliver());
        pages.forEach((page) => page.deliver());
      }
    };
    play(1, [human, handedOver]);
    relay.setBots([2]);
    play(1, [human, handedOver]);
    const beforeBot = inputsSent();
    play(4, [human, handedOver]);
    expect(inputsSent()).toBe(beforeBot);
    expect(handedOver.views.at(-1)!.bots).toEqual([2]);
    expect(reports).toHaveLength(1);
    expect(reports[0].steps.some((step) => step.bots !== undefined)).toBe(true);
    expect(reports[0].pages.map((page) => ('state' in page ? page.state : page.missing))).toEqual(
      [playRealtime(walking, reports[0]), playRealtime(driftingWalker, reports[0])],
    );
    relay.setBots([]);
    play(3, [human, handedOver]);
    expect(inputsSent()).toBeGreaterThan(beforeBot);
    expect(handedOver.views.at(-1)!.bots).toEqual([]);
    human.socket.close();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    const back = plug(relay, FakeSocket.opened.at(-1)!);
    const late = pageOf(browser, relay, walking, {});
    play(2, [back, handedOver, late]);
    const played = steps(watcher.heard) as StepRecord<ShoveInput>[];
    expect(played.filter((step) => step.bots !== undefined)).toHaveLength(5);
    const expected = playRealtime(walking, { seed: 'dev-seed', seats: 2, steps: played });
    expect([human, handedOver, late].map((page) => page.views.at(-1)!.current)).toEqual([expected, expected, expected]);
  });

  it('carry on the same match through a relay restart, from the state they hold', () => {
    vi.useFakeTimers();
    const browser = fakeBrowser();
    const before = relayOf(2);
    const pages = [pageOf(browser, before, shove, { move: 'down' }), pageOf(browser, before, shove, { move: 'right' })];
    const watcher = enter(before);
    for (let step = 0; step < 3; step += 1) {
      before.tick();
      browser.frame(step * 50);
      pages.forEach((page) => page.deliver());
    }
    const played = steps(watcher.heard);
    pages.forEach((page) => page.socket.close());
    const after = relayOf(2, () => {}, { id: 'after-restart', seed: 'new-seed', seats: 2 });
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    const back = FakeSocket.opened.slice(-2).map((socket) => plug(after, socket));
    back.forEach((page) => page.deliver());
    for (let step = 0; step < 2; step += 1) {
      after.tick();
      browser.frame(1000 + step * 50);
      back.forEach((page) => page.deliver());
    }
    const later = enter(after);
    const resumed = snapshotOf(later.heard);
    expect(resumed).toMatchObject({ match: { id: 'dev-match' }, base: { from: 'state', step: 2 } });
    const expected = playRealtime(shove, { seed: 'dev-seed', seats: 2, steps: [...played, ...resumed.steps] as StepRecord<ShoveInput>[] });
    expect(pages.map((page) => page.views.at(-1)!.current)).toEqual([expected, expected]);
    expect(pages.map((page) => page.views.at(-1)!.seat)).toEqual([1, 2]);
  });
});
