// Node rewrites a setTimeout delay past 2^31-1 ms to 1 ms and spins, so a long wait is a chain of bounded sleeps to one deadline.
import type { WorldHostClock } from '../../world/host/index.js';

export type { WorldHostClock };

export const NATIVE_TIMER_MAX_MS = 2_147_483_647;

export function createNodeWorldClock(): WorldHostClock {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const disarm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    now: () => Date.now(),
    // setImmediate runs before any timer; setTimeout(0) would sit behind pending I/O.
    yieldTurn: () => new Promise<void>((resolve) => { setImmediate(resolve); }),
    arm(delayMs, fire) {
      disarm();
      if (delayMs === null) return;
      // Each wake re-measures against the deadline, so time a laptop spent asleep is not added to the wait.
      const deadline = Date.now() + Math.max(0, delayMs);
      const step = (): void => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          timer = null;
          fire();
          return;
        }
        timer = setTimeout(step, Math.min(remaining, NATIVE_TIMER_MAX_MS));
      };
      timer = setTimeout(step, Math.min(Math.max(0, delayMs), NATIVE_TIMER_MAX_MS));
    },
  };
}
