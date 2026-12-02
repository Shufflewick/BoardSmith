import type { ReconnectTimer } from './multiplayer-host.js';

export function manualGraceTimer() {
  const pending = new Set<{ delayMs: number; fire: () => void }>();
  const timer: ReconnectTimer = (delayMs, fire) => {
    const entry = { delayMs, fire };
    pending.add(entry);
    return () => pending.delete(entry);
  };
  return {
    timer,
    armed: () => [...pending].map((entry) => entry.delayMs),
    elapse: async () => {
      const due = [...pending];
      pending.clear();
      for (const entry of due) entry.fire();
      // The cover's bot pump is fire-and-forget; let it settle.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}
