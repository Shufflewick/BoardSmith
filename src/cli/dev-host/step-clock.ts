export interface StepTimer {
  now(): number;
  after(ms: number, fire: () => void): () => void;
}

export const STEP_CATCH_UP_LIMIT = 3;

const nodeTimer: StepTimer = {
  now: () => performance.now(),
  after(ms, fire) {
    const timer = setTimeout(fire, ms);
    return () => clearTimeout(timer);
  },
};

// Each wake is aimed at the next step's due time, so late timer callbacks (Windows wakes on ~15.6 ms ticks) do not add up (#2158).
export function playSteps(ms: number, play: () => void, timer: StepTimer = nodeTimer): () => void {
  let stopped = false;
  let due = timer.now() + ms;
  let cancel = timer.after(ms, wake);
  function wake(): void {
    const now = timer.now();
    for (let caught = 0; due <= now && caught < STEP_CATCH_UP_LIMIT && !stopped; caught++) {
      play();
      due += ms;
    }
    if (stopped) return;
    if (due <= now) due = now + ms;
    cancel = timer.after(due - now, wake);
  }
  return () => {
    stopped = true;
    cancel();
  };
}
