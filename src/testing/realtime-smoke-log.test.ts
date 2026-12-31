import { describe, expect, it } from 'vitest';

import { stateChecksum } from '../realtime/checksum.js';
import { playRealtime, type RealtimeGame, type StepRecord } from '../realtime/game.js';
import { REALTIME_PROTOCOL_VERSION } from '../realtime/protocol.js';
import { RealtimePageLog, changedTheState, controlProblem, matchEnded, touchControlMissing } from './realtime-smoke-log.js';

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

  it('sees a change that is gone again by the last step, such as a held button that did nothing else (#2232)', () => {
    const holding: RealtimeGame<boolean, number> = { seats: { min: 1, max: 2 }, setup: () => false, step: (_state, { inputs }) => inputs.has(1), outcome: () => null };
    const deaf: RealtimeGame<boolean, number> = { ...holding, step: (state) => state };
    const one = pageWith('page one', 1, []);
    expect(changedTheState(holding, one, 0, 2)).toBe(true);
    expect(changedTheState(holding, one, 1, 2)).toBe(false);
    expect(changedTheState(deaf, one, 0, 2)).toBe(false);
  });

  it('knows once the match has ended, after which no press can change it', () => {
    const toOne: RealtimeGame<number, number> = { ...counter, outcome: (state) => (state >= 1 ? { winners: [1] } : null) };
    const one = pageWith('page one', 1, []);
    expect([0, 1, 2].map((end) => matchEnded(toOne, one, end))).toEqual([false, true, true]);
  });

  it('notes a second snapshot, which the relay sends only to a page out of step or reconnecting', () => {
    const one = pageWith('page one', 1, []);
    one.heard(JSON.stringify({ type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat: 1, base: { from: 'setup' }, steps, status }));
    expect(one.problems).toEqual([expect.stringMatching(/^page one was sent the match again by the relay/)]);
  });

  it('says at which point a touch control was missing, and what the page showed then (#1955)', () => {
    const pad = { touch: '.pad' };
    expect(touchControlMissing(pad, 'with the Action Panel not found either', { control: 'absent', notice: '' })).toBe(
      "the touch control .pad could not be pressed on seat 1's page, a 390x844 touch screen, with the Action Panel not found either. Nothing on the page matches it.",
    );
    expect(touchControlMissing(pad, 'after the Action Panel was turned on', { control: 'hidden', notice: '' })).toBe(
      "the touch control .pad could not be pressed on seat 1's page, a 390x844 touch screen, after the Action Panel was turned on. The page has it, but hidden.",
    );
    expect(touchControlMissing(pad, 'just after it was found', { control: 'absent', notice: 'The game is paused.' })).toBe(
      "the touch control .pad could not be pressed on seat 1's page, a 390x844 touch screen, just after it was found. Nothing on the page matches it. The page says: The game is paused.",
    );
  });
});
