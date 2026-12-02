import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { undoFenceFixtureDefinition } from './fixtures/undo-fence-fixture.js';
import type { Op } from '../stateless-ops.js';

const gameOptions = { playerCount: 2, seed: 't' };

describe('UNDO-01: notUndoable action blocks undo', () => {
  it('refuses undo after a .notUndoable() action, naming the blocking action', async () => {
    const session = createHeadlessSession(undoFenceFixtureDefinition, gameOptions);
    await session.start();

    const lock = await session.send(1, { type: 'action', actionName: 'lock', player: 1, args: {} });
    expect(lock.success).toBe(true);

    const undo = await session.send(1, { type: 'undo', player: 1 });

    expect(undo.success).toBe(false);
    expect(undo.error).toMatch(/lock/i);
  });

  it('negative control: an ordinary undoable action still undoes successfully', async () => {
    const session = createHeadlessSession(undoFenceFixtureDefinition, gameOptions);
    await session.start();

    const play = await session.send(1, { type: 'action', actionName: 'play', player: 1, args: {} });
    expect(play.success).toBe(true);

    const undo = await session.send(1, { type: 'undo', player: 1 });

    expect(undo.success).toBe(true);
  });
});
