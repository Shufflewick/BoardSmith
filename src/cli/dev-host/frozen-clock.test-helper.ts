import type { WorldHostClock } from '../../world/host/index.js';

// arm never fires, so every drain is one the test asked for and nothing runs between setup and assertion.
export function frozenClock(start: number): WorldHostClock & { set(to: number): void } {
  let now = start;
  return {
    now: () => now,
    arm: () => {},
    yieldTurn: () =>
      new Promise<void>((resolve) => {
        setImmediate(resolve);
      }),
    set(to) {
      now = to;
    },
  };
}
