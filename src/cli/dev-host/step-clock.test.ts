import { describe, expect, it } from 'vitest';

import { playSteps, STEP_CATCH_UP_LIMIT, type StepTimer } from './step-clock.js';

// Windows wakes a timer only on its ~15.6 ms ticks, so every callback fires late (#2158).
const TICK_MS = 15.625;
const STEP_MS = 50;

function lateTimer() {
  let now = 0;
  let waits: { readonly at: number; readonly fire: () => void }[] = [];
  const timer: StepTimer = {
    now: () => now,
    after(ms, fire) {
      const wait = { at: Math.ceil((now + ms) / TICK_MS) * TICK_MS, fire };
      waits.push(wait);
      return () => {
        waits = waits.filter((other) => other !== wait);
      };
    },
  };
  const runUntil = (time: number) => {
    for (;;) {
      const next = waits.filter((wait) => wait.at <= time).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      waits = waits.filter((wait) => wait !== next);
      now = Math.max(now, next.at);
      next.fire();
    }
    now = time;
  };
  // The event loop is blocked, so no callback runs until it frees up at `time`.
  const stallUntil = (time: number) => {
    now = time;
    runUntil(time);
  };
  return { timer, runUntil, stallUntil };
}

describe('playSteps', () => {
  it('plays 20 steps after each second though every wake fires late', () => {
    const clock = lateTimer();
    let played = 0;
    playSteps(STEP_MS, () => played++, clock.timer);
    for (let second = 1; second <= 10; second++) {
      clock.runUntil(second * 1000 + TICK_MS);
      expect(played).toBe(second * 20);
    }
  });

  it('makes up no more than the catch-up limit after a long stall, then keeps pace again', () => {
    const clock = lateTimer();
    let played = 0;
    playSteps(STEP_MS, () => played++, clock.timer);
    clock.runUntil(1000 + TICK_MS);
    clock.stallUntil(11_000);
    clock.runUntil(12_000 + TICK_MS);
    expect(played).toBe(40 + STEP_CATCH_UP_LIMIT);
  });

  it('catches up with steps at least half a step apart, so a page can answer each in time', () => {
    const clock = lateTimer();
    const times: number[] = [];
    playSteps(STEP_MS, () => times.push(clock.timer.now()), clock.timer);
    clock.runUntil(1000 + TICK_MS);
    clock.stallUntil(11_000);
    clock.runUntil(12_000);
    const gaps = times.slice(1).map((time, at) => time - times[at]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(STEP_MS / 2);
  });

  it('plays nothing once stopped', () => {
    const clock = lateTimer();
    let played = 0;
    const stop = playSteps(STEP_MS, () => played++, clock.timer);
    clock.runUntil(1000 + TICK_MS);
    stop();
    clock.runUntil(5000);
    expect(played).toBe(20);
  });
});
