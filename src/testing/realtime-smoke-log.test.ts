import { describe, expect, it } from 'vitest';

import { stateChecksum } from '../realtime/checksum.js';
import { playRealtime, type RealtimeGame, type StepRecord } from '../realtime/game.js';
import { REALTIME_PROTOCOL_VERSION } from '../realtime/protocol.js';
import { RealtimePageLog, controlProblem } from './realtime-smoke-log.js';

const counter: RealtimeGame<number, number> = {
  seats: { min: 1, max: 2 },
  setup: () => 0,
  step: (state, { inputs }) => state + (inputs.get(1) ?? 0),
  outcome: () => null,
};

const match = { id: 'm', seed: 's', seats: 2 };
const status = { paused: false, stepsPerSecond: 20 };
const steps: StepRecord<number>[] = [{ inputs: {}, reveal: 0 }, { inputs: { 1: 1 }, reveal: 0 }, { inputs: {}, reveal: 0 }];
const key = { key: 'Space' };

function pageWith(name: string, seat: number, checksums: number[]): RealtimePageLog {
  const page = new RealtimePageLog(name);
  page.heard(JSON.stringify({ type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat, base: { from: 'setup' }, steps, status }));
  page.said(JSON.stringify({ type: 'checksums', snapshot: 1, from: 0, checksums }));
  return page;
}

const played = (upTo: number) => stateChecksum(playRealtime(counter, { seed: 's', seats: 2, steps: steps.slice(0, upTo + 1) }));

describe('the real-time smoke check (#1922)', () => {
  it('passes a control whose input both pages played', () => {
    const one = pageWith('page one', 1, [played(0), played(1), played(2)]);
    const two = pageWith('page two', 2, [played(0), played(1), played(2)]);
    expect(controlProblem(counter, one, [one, two], key, 0, 2)).toBeNull();
  });

  it('names the page whose state differs from the steps played headless', () => {
    const one = pageWith('page one', 1, [played(0), played(1), played(2)]);
    const two = pageWith('page two', 2, [played(0), played(1), played(0)]);
    expect(controlProblem(counter, one, [one, two], key, 0, 2)).toMatch(/^After step 2, page two held a state with checksum \d+, but playing .* is not deterministic/);
  });

  it('says when no step after the press carried the seat\'s input', () => {
    const one = pageWith('page one', 1, [played(0), played(1), played(2)]);
    expect(controlProblem(counter, one, [one], key, 1, 2)).toMatch(/no step the relay played through step 2 carried an input from seat 1/);
  });

  it('notes a second snapshot, which the relay sends only to a page out of step or reconnecting', () => {
    const one = pageWith('page one', 1, []);
    one.heard(JSON.stringify({ type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat: 1, base: { from: 'setup' }, steps, status }));
    expect(one.problems).toEqual([expect.stringMatching(/^page one was sent the match again by the relay/)]);
  });
});
