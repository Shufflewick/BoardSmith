import { describe, it, expect } from 'vitest';

import { ENGINE_CONTRACT } from './index.js';

describe('engine contract', () => {
  it('records a usable summary for every revision', () => {
    for (const entry of ENGINE_CONTRACT.history) {
      expect(entry.summary.length, `revision ${entry.revision} has no usable summary`).toBeGreaterThan(20);
    }
  });

  it('has a monotonic, gap-free history ending at the current revision', () => {
    const revisions = ENGINE_CONTRACT.history.map((entry) => entry.revision);
    expect(revisions).toEqual(revisions.map((_, index) => index + 1));
    expect(ENGINE_CONTRACT.revision).toBe(revisions[revisions.length - 1]);
  });
});
