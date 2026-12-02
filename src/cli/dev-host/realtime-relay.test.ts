import { afterEach, describe, expect, it, vi } from 'vitest';
import { playRealtime, startRealtime, stateChecksum as stateChecksumOf, type InputValue, type RealtimeGame, type RealtimeView, type RelayMessage, type StepRecord } from '../../realtime/index.js';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';
import { fakeBrowser, FakeSocket } from '../../realtime/fake-browser.test-helper.js';
import { createRealtimeRelay, describeDesync, type DesyncReport } from './realtime-relay.js';

type Message = RelayMessage<InputValue>;

function relayOf(seats: number, desynced: (report: DesyncReport) => void = () => {}) {
  let reveal = 100;
  return createRealtimeRelay({ seats, seed: 'dev-seed', reveal: () => (reveal += 1), desynced });
}

const checksums = (from: number, ...values: number[]) => JSON.stringify({ type: 'checksums', from, checksums: values });
const stateMessage = (step: number, state: unknown) => JSON.stringify({ type: 'state', step, state });
const captures = (heard: Message[]) => heard.filter((message) => message.type === 'capture');

function listener() {
  const heard: Message[] = [];
  return { heard, send: (message: Message) => heard.push(message) };
}

const steps = (heard: Message[]) => heard.flatMap((message) => (message.type === 'step' ? [message.step] : []));

describe('the dev relay', () => {
  it('seats each page in the lowest free seat, and lets a page past the last seat watch', () => {
    const relay = relayOf(2);
    const pages = [listener(), listener(), listener()];
    pages.forEach((page) => relay.join(page.send));
    expect(pages.map((page) => page.heard[0])).toEqual([
      { type: 'start', seed: 'dev-seed', seats: 2, seat: 1, steps: [] },
      { type: 'start', seed: 'dev-seed', seats: 2, seat: 2, steps: [] },
      { type: 'start', seed: 'dev-seed', seats: 2, seat: null, steps: [] },
    ]);
  });

  it('frees a seat when its page leaves, for the next page to take', () => {
    const relay = relayOf(2);
    const first = relay.join(listener().send);
    relay.join(listener().send);
    first.leave();
    const next = listener();
    relay.join(next.send);
    expect(next.heard[0]).toMatchObject({ seat: 1 });
  });

  it('sends every page each step on its clock, with each seat\'s input for that step and a fresh relay number', () => {
    const relay = relayOf(2);
    const one = listener();
    const watcher = listener();
    const seat1 = relay.join(one.send);
    relay.join(listener().send);
    relay.join(watcher.send);
    seat1.receive(JSON.stringify({ type: 'input', step: 1, input: { move: 'down' } }));
    relay.tick();
    relay.tick();
    expect(watcher.heard.slice(1)).toEqual([
      { type: 'step', index: 0, step: { inputs: {}, reveal: 101 } },
      { type: 'step', index: 1, step: { inputs: { 1: { move: 'down' } }, reveal: 102 } },
    ]);
    expect(one.heard.slice(1)).toEqual(watcher.heard.slice(1));
  });

  it('never waits for a late input: one for a step already played applies at the next step', () => {
    const relay = relayOf(1);
    const page = listener();
    const seat = relay.join(page.send);
    relay.tick();
    relay.tick();
    seat.receive(JSON.stringify({ type: 'input', step: 0, input: { move: 'left' } }));
    relay.tick();
    expect(steps(page.heard).map((step) => step.inputs)).toEqual([{}, {}, { 1: { move: 'left' } }]);
  });

  it('loses no input: a late one that lands on a step its seat already has an input for plays at the step after', () => {
    const relay = relayOf(1);
    const page = listener();
    const seat = relay.join(page.send);
    relay.tick();
    seat.receive(JSON.stringify({ type: 'input', step: 0, input: { move: 'left', push: true } }));
    seat.receive(JSON.stringify({ type: 'input', step: 1, input: { move: 'down' } }));
    relay.tick();
    relay.tick();
    expect(steps(page.heard).map((step) => step.inputs)).toEqual([{}, { 1: { move: 'left', push: true } }, { 1: { move: 'down' } }]);
  });

  it('drops the inputs a page left waiting when it leaves, so the next page in its seat does not play them', () => {
    const relay = relayOf(1);
    const leaving = relay.join(listener().send);
    leaving.receive(JSON.stringify({ type: 'input', step: 1, input: { move: 'down' } }));
    leaving.leave();
    const next = listener();
    relay.join(next.send);
    relay.tick();
    relay.tick();
    expect(steps(next.heard).map((step) => step.inputs)).toEqual([{}, {}]);
  });

  it('gives a page that joins late every step played so far', () => {
    const relay = relayOf(2);
    const seat = relay.join(listener().send);
    seat.receive(JSON.stringify({ type: 'input', step: 0, input: { move: 'down' } }));
    relay.tick();
    const late = listener();
    relay.join(late.send);
    expect(late.heard[0]).toMatchObject({ seat: 2, steps: [{ inputs: { 1: { move: 'down' } }, reveal: 101 }] });
  });

  it('refuses input it cannot place, saying why', () => {
    const relay = relayOf(1);
    const seat = relay.join(listener().send);
    const watcher = relay.join(listener().send);
    expect(() => watcher.receive(JSON.stringify({ type: 'input', step: 0, input: {} }))).toThrow(
      'This page watches without a seat, so the relay takes no input from it.',
    );
    expect(() => seat.receive('{')).toThrow('The relay takes JSON messages, got "{".');
    expect(() => seat.receive(JSON.stringify({ type: 'input', step: 1.5, input: {} }))).toThrow(
      'The relay takes { "type": "input", "step": <whole number of at least 0>, "input": <value> }, got {"type":"input","step":1.5,"input":{}}.',
    );
    expect(() => seat.receive(JSON.stringify({ type: 'input', step: 3, input: {} }))).toThrow(
      'This page sent an input for step 3, but the relay takes inputs only up to step 2, 2 steps past the next one it plays (step 0).',
    );
    seat.receive(JSON.stringify({ type: 'input', step: 1, input: {} }));
    seat.receive(JSON.stringify({ type: 'input', step: 1, input: {} }));
    expect(() => seat.receive(JSON.stringify({ type: 'input', step: 1, input: {} }))).toThrow(
      'This page already has an input waiting for every step up to step 2, so it is sending more than one a step.',
    );
  });
});

describe('the dev relay checking that pages agree', () => {
  function disagreeing() {
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report));
    const heard = [listener(), listener(), listener()];
    const [one, two, watcher] = heard.map((page) => relay.join(page.send));
    relay.tick();
    relay.tick();
    one.receive(checksums(0, 11, 22));
    watcher.receive(checksums(0, 11));
    two.receive(checksums(0, 11, 23));
    return { relay, reports, heard, one, two, watcher };
  }

  it('takes checksums from seated and watching pages alike, and asks nothing while they agree', () => {
    const relay = relayOf(1, () => {
      throw new Error('No desync here.');
    });
    const heard = [listener(), listener()];
    const [seat, watcher] = heard.map((page) => relay.join(page.send));
    relay.tick();
    seat.receive(checksums(0, 5));
    watcher.receive(checksums(0, 5));
    expect(heard.flatMap((page) => captures(page.heard))).toEqual([]);
  });

  it('asks each page that played the first step pages disagree on for its state after it', () => {
    const { heard } = disagreeing();
    expect(heard.map((page) => captures(page.heard))).toEqual([[{ type: 'capture', step: 1 }], [{ type: 'capture', step: 1 }], []]);
  });

  it('once every page asked answers, reports the input log through that step and each page\'s state', () => {
    const { reports, one, two } = disagreeing();
    one.receive(stateMessage(1, { x: 1 }));
    expect(reports).toEqual([]);
    two.receive(stateMessage(1, { x: 2 }));
    expect(reports).toEqual([
      {
        seed: 'dev-seed',
        seats: 2,
        steps: [{ inputs: {}, reveal: 101 }, { inputs: {}, reveal: 102 }],
        step: 1,
        pages: [
          { page: 1, seat: 1, checksum: 22, state: { x: 1 } },
          { page: 2, seat: 2, checksum: 23, state: { x: 2 } },
        ],
      },
    ]);
  });

  it('reports a page that leaves before answering as sending no state, and only the first desync', () => {
    const { relay, reports, heard, one, two, watcher } = disagreeing();
    two.leave();
    one.receive(stateMessage(1, { x: 1 }));
    expect(reports.map((report) => report.pages)).toEqual([
      [
        { page: 1, seat: 1, checksum: 22, state: { x: 1 } },
        { page: 2, seat: 2, checksum: 23, missing: 'it left before sending its state' },
      ],
    ]);
    relay.tick();
    one.receive(checksums(2, 9));
    watcher.receive(checksums(1, 22, 8));
    expect(heard.map((page) => captures(page.heard).length)).toEqual([1, 1, 0]);
    expect(reports).toHaveLength(1);
  });

  it('reports, rather than refuses, a state played again that is not plain JSON, since that is what a desync looks like', () => {
    const { reports, one, two } = disagreeing();
    one.receive(stateMessage(1, { x: 1 }));
    two.receive(stateMessage(1, { x: 1.5 }));
    expect(reports[0].pages[1]).toEqual({ page: 2, seat: 2, checksum: 23, missing: expect.stringMatching(/^its state after playing the steps again cannot be compared: .* but state\.x is 1\.5$/) });
  });

  it('reports even when every page asked leaves before answering', () => {
    const { reports, one, two } = disagreeing();
    one.leave();
    two.leave();
    expect(reports[0].pages.map((page) => 'missing' in page)).toEqual([true, true]);
    expect(describeDesync(reports[0])).toContain('Page 1 (seat 1) sent no state to compare: it left before sending its state.');
  });

  it('refuses checksums and states it cannot place, saying why', () => {
    const { one, watcher } = disagreeing();
    expect(() => one.receive(checksums(1, 5))).toThrow('This page sent checksums from step 1, but its next checksum is for step 2, since it has sent 2.');
    expect(() => one.receive(checksums(2, 5))).toThrow('This page sent a checksum for step 2, but the relay has played only up to step 1.');
    expect(() => one.receive(checksums(2, -1))).toThrow(
      'The relay takes { "type": "checksums", "from": <whole number of at least 0>, "checksums": [<whole number from 0 to 4294967295>, ...] }, got {"type":"checksums","from":2,"checksums":[-1]}.',
    );
    expect(() => watcher.receive(stateMessage(1, {}))).toThrow('The relay did not ask this page for its state after step 1.');
    expect(() => one.receive(JSON.stringify({ type: 'nap' }))).toThrow(
      'The relay takes "input", "checksums" and "state" messages, got {"type":"nap"}.',
    );
  });
});

describe('describeDesync', () => {
  const report = (pages: DesyncReport['pages']): DesyncReport => ({ seed: 's', seats: 3, steps: [], step: 4, pages });

  it('names the pages that agree, and where each other page first differs from them', () => {
    const text = describeDesync(
      report([
        { page: 1, seat: 1, checksum: stateChecksumOf({ x: 1, y: [1, 2] }), state: { x: 1, y: [1, 2] } },
        { page: 2, seat: 2, checksum: stateChecksumOf({ x: 1, y: [1, 3] }), state: { x: 1, y: [1, 3] } },
        { page: 3, seat: null, checksum: stateChecksumOf({ x: 1, y: [1, 2] }), state: { x: 1, y: [1, 2] } },
      ]),
    );
    expect(text).toBe(
      [
        'Pages disagree after step 4.',
        '  Page 1 (seat 1) and page 3 (watching) agree.',
        '  Page 2 (seat 2) first differs at state.y[1]: 3 there, 2 on page 1.',
      ].join('\n'),
    );
  });

  it('names a page that sent no state, whichever side it was on', () => {
    const text = describeDesync(
      report([
        { page: 1, seat: 1, checksum: stateChecksumOf({ x: 1 }), state: { x: 1 } },
        { page: 2, seat: 2, checksum: stateChecksumOf({ x: 1 }), state: { x: 1 } },
        { page: 3, seat: 3, checksum: 9, missing: 'it left before sending its state' },
      ]),
    );
    expect(text).toBe(
      [
        'Pages disagree after step 4.',
        '  Page 1 (seat 1) and page 2 (seat 2) agree.',
        '  Page 3 (seat 3) sent no state to compare: it left before sending its state.',
      ].join('\n'),
    );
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
      ].join('\n'),
    );
  });
});

describe('pages on the dev relay', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('each draw the state the relay\'s own steps play to, with each seat moving its own pawn', () => {
    const browser = fakeBrowser();
    const relay = relayOf(2);
    const held: ShoveInput[] = [{ move: 'down' }, { move: 'right' }];
    const drawn: RealtimeView<ShoveState>[][] = [[], []];
    const pages = held.map((input, index) => {
      startRealtime({
        game: shove,
        readInput: () => input,
        draw: (view) => drawn[index].push(view),
        stopped: (error) => {
          throw error;
        },
      });
      const socket: FakeSocket = browser.socket();
      return { socket, seat: relay.join((message) => socket.receive(message)) };
    });
    const watcher = listener();
    relay.join(watcher.send);
    for (let step = 0; step < 6; step += 1) {
      relay.tick();
      for (const page of pages) {
        for (const sent of page.socket.sent.splice(0)) page.seat.receive(JSON.stringify(sent));
      }
    }
    browser.frame(1000);
    // The relay carries inputs without reading them; these came from shove pages.
    const played = steps(watcher.heard) as StepRecord<ShoveInput>[];
    const expected = playRealtime(shove, { seed: 'dev-seed', seats: 2, steps: played });
    expect(drawn.map((views) => views.at(-1)!.current)).toEqual([expected, expected]);
    expect(expected.pawns.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 0, y: 4 }, { x: 6, y: 0 }]);
  });

  it('find where two pages split, and the report it saves plays offline to the state the honest page held', () => {
    const browser = fakeBrowser();
    const reports: DesyncReport[] = [];
    const relay = relayOf(2, (report) => reports.push(report));
    // The second page's game wrongly scores a point for pawn 2 once pawn 1 has walked to row 3.
    const drifting: RealtimeGame<ShoveState, ShoveInput> = {
      setup: shove.setup,
      step: (state, step) => {
        const next = shove.step(state, step);
        return next.pawns[0].y < 3 ? next : { ...next, pawns: [next.pawns[0], { ...next.pawns[1], score: next.pawns[1].score + 1 }] };
      },
    };
    const pages = [shove, drifting].map((game) => {
      startRealtime({ game, readInput: (): ShoveInput => ({ move: 'down' }), draw: () => {}, stopped: (error) => { throw error; } });
      const socket: FakeSocket = browser.socket();
      return { socket, seat: relay.join((message) => socket.receive(message)) };
    });
    const deliver = () => {
      for (const page of pages) for (const sent of page.socket.sent.splice(0)) page.seat.receive(JSON.stringify(sent));
    };
    for (let step = 0; step < 8 && reports.length === 0; step += 1) {
      relay.tick();
      browser.frame(step * 50);
      deliver();
      deliver();
    }
    expect(reports).toHaveLength(1);
    const [report] = reports;
    const honest = playRealtime(shove, report);
    expect(report.pages.map((page) => ('state' in page ? page.state : page.missing))).toEqual([honest, playRealtime(drifting, report)]);
    expect(honest.pawns[0].y).toBe(3);
    expect(describeDesync(report)).toContain(`Page 2 (seat 2) first differs at state.pawns[1].score: 1 there, 0 on page 1.`);
  });
});
