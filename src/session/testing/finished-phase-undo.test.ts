import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { undoFenceFixtureDefinition } from './fixtures/undo-fence-fixture.js';
import type { Op } from '../stateless-ops.js';
import { succeeded } from '../op-result.test-helper.js';
import { snapshotTree } from '../../engine/utils/index.js';

const gameOptions = { playerCount: 2, seed: 't' };

describe('UNDO-02: undo refused once the game is finished', () => {
  it('refuses undo after game.phase becomes "finished", naming the reason', async () => {
    const session = createHeadlessSession(undoFenceFixtureDefinition, gameOptions);
    await session.start();

    const end = succeeded(await session.send(1, { type: 'action', actionName: 'endGame', player: 1, args: {} }));
    expect(end.success).toBe(true);
    // phase is a top-level field of the serialized state, not in the attribute bag (GAME_TOP_LEVEL_FIELDS)
    expect(snapshotTree(end.snapshot).phase).toBe('finished');

    const undo = await session.send(1, { type: 'undo', player: 1 });

    expect(undo.success).toBe(false);
    expect(undo.error).toMatch(/finish/i);
  });
});
