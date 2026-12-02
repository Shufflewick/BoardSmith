import { afterEach, describe, expect, it, vi } from 'vitest';
import { playRealtime, startRealtime, type InputValue, type RealtimeView, type RelayMessage, type StepRecord } from '../../realtime/index.js';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';
import { fakeBrowser, FakeSocket } from '../../realtime/fake-browser.test-helper.js';
import { createRealtimeRelay } from './realtime-relay.js';

type Message = RelayMessage<InputValue>;

function relayOf(seats: number) {
  let reveal = 100;
  return createRealtimeRelay({ seats, seed: 'dev-seed', reveal: () => (reveal += 1) });
}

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
});
