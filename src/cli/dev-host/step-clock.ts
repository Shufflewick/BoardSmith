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
  let due = timer.now() + ms;
  let cancel = timer.after(ms, wake);
  function wake(): void {
    const now = timer.now();
    if (now < due) {
      cancel = timer.after(due - now, wake);
      return;
    }
    due = Math.max(due, now - (STEP_CATCH_UP_LIMIT - 1) * ms) + ms;
    play();
    // Pages send each input in reply to a step, INPUT_DELAY_STEPS ahead, so catch-up steps leave them time to answer.
    cancel = timer.after(Math.max(due - now, ms / 2), wake);
  }
  return () => cancel();
}
