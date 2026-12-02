// @vitest-environment jsdom
// Deliberately installs no matchMedia stub: importing the barrel under jsdom without one is the test.
import { describe, it, expect } from 'vitest';

// Loaded at collection, where no test timeout applies (#365); the rejection is kept so the first test fails by name.
const barrel: { module?: typeof import('../index.js'); error?: unknown } = await import('../index.js').then(
  (module) => ({ module }),
  (error: unknown) => ({ error }),
);

describe('boardsmith/ui barrel import — TOOL-03 (D19): side-effect-free under jsdom', () => {
  it('imports the ui barrel under jsdom with no matchMedia stub without throwing', () => {
    expect(barrel.error).toBeUndefined();
    expect(barrel.module).toBeDefined();
  });

  it('prefersReducedMotion is defined on the barrel after a no-stub import', () => {
    expect(barrel.module?.prefersReducedMotion).toBeDefined();
  });

  it('no longer exports the removed animation composables (#505)', () => {
    const exported = Object.keys(barrel.module ?? {});
    expect(exported).toContain('prefersReducedMotion');
    for (const removed of ['useElementAnimation', 'useElementChangeTracker', 'useCountTracker']) {
      expect(exported).not.toContain(removed);
    }
  });

  it('prefersReducedMotion lives in its own module and the barrel re-exports that same ref (#505)', async () => {
    // Dynamic import: the module under test is the new home, checked for identity with the barrel's export.
    const home = await import('./reducedMotion.js');
    expect(barrel.module?.prefersReducedMotion).toBe(home.prefersReducedMotion);
  });
});
