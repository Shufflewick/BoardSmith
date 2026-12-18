import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import type { OpResult } from '../stateless-ops.js';
import { eachPlayerFixtureDefinition } from './fixtures/each-player-fixture.js';
import { succeeded } from '../op-result.test-helper.js';
import { snapshotFlowState } from '../../engine/utils/index.js';

const gameOptions = { playerCount: 2, seed: 't' };

function currentPlayer(result: OpResult): number | undefined {
  if (!result.success || !('snapshot' in result)) return undefined;
  return snapshotFlowState(result.snapshot)?.currentPlayer;
}

describe('eachPlayer flow-state crosses the structured-clone boundary', () => {
  it('starts and rotates players without a DataCloneError', async () => {
    const session = createHeadlessSession(eachPlayerFixtureDefinition, gameOptions);

    // start() broadcasts views; a live Player in the flow state would throw DataCloneError here
    await session.start();

    const p1 = await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    expect(p1.success).toBe(true);
    expect(currentPlayer(p1)).toBe(2);

    const p2 = await session.send(2, { type: 'action', actionName: 'pass', player: 2, args: {} });
    expect(p2.success).toBe(true);
    expect(currentPlayer(p2)).toBe(1);
  });

  it('serializes element-valued flow variables in the snapshot (no live class instances)', async () => {
    const session = createHeadlessSession(eachPlayerFixtureDefinition, gameOptions);
    await session.start();
    const res = succeeded(await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} }));

    expect(() => structuredClone(res.snapshot)).not.toThrow();
  });
});
