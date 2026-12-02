// Injected so a test never waits for a due time, and so firing due events now can offset the world's clock.
export interface WorldHostClock {
  now(): number;
  arm(delayMs: number | null, fire: () => void): void;
  // Lets the runtime breathe between catch-up rounds, so a handler re-arming at zero delay slows the host instead of wedging it.
  yieldTurn(): Promise<void>;
}
