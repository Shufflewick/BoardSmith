import { describe, expect, it, vi } from 'vitest';
import { smokeOf } from './smoke-walk.test-helper.js';
import { boardThatHangsWhenPressed } from './smoke-fixtures.test-helper.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

describe('boardsmith smoke', () => {
  it('#618: fails a board that hangs the page for good after a press, at the step that met the hang, on the page clock rather than the whole-run limit', async () => {
    const { outcome, steps } = await smokeOf(false, boardThatHangsWhenPressed());

    expect(steps).toContain('smoke step 2: pressing the board\'s "Spin"');
    expect(outcome.passed).toBe(false);
    expect(outcome.summary, outcome.summary).toMatch(/The walk could not go on at step \d+ of the game dealt from seed "smoke": the page stopped answering for 60s/);
    // Room for the whole run's 600s limit, so a walk that waits on the hung page reports that limit here.
  }, 700_000);
});
