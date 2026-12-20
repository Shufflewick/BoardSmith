import { describe, expect, it, vi } from 'vitest';
import { smokeOf } from './smoke-walk.test-helper.js';
import { closedBarGame } from './smoke-fixtures.test-helper.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

describe('boardsmith smoke', () => {
  it('#1827: advises, and passes, a custom board that never starts an action, or starts one only off a phone', async () => {
    const { outcome } = await smokeOf(false, closedBarGame({ boardStarts: ['draw'], hiddenOnPhones: true }));

    expect(outcome.passed, outcome.summary).toBe(true);
    expect(outcome.summary).toMatch(
      / with no error\. Smoke used the panel to start "play" and saw no board start for it\. On a phone, smoke used the panel to start "draw" and saw no board start for it\. The Action Panel starts OFF on a custom board, so a player finds them only by opening Actions: check the board offers them\.$/,
    );
  });

  it('#1827: gives no advice for a custom board that starts every action, on a phone too, behind controls that start nothing', async () => {
    const { outcome } = await smokeOf(false, closedBarGame({ boardStarts: ['draw', 'play'], decoys: 3 }));

    expect(outcome.passed, outcome.summary).toBe(true);
    expect(outcome.summary).toMatch(/^Served by `boardsmith dev` from a fresh start and dealt from seed "smoke", a seated player took "draw", "play" and pressed \d+ board controls?, with no error\.$/);
  });
});
