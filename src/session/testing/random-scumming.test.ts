import { describe, it, expect } from 'vitest';

import { executeOp, SUBMISSION_OP_TYPES, type GameDefinitionLike, type ExecutableOp, type OpResult } from '../stateless-ops.js';
import type { HeadlessOp } from '../../testing/headless-session.js';
import { boundaryKeyOf } from './boundary-stamp.js';
import { snapshotTree, type GameStateSnapshot } from '../../engine/utils/index.js';
import {
  fencedScumDefinition,
  unfencedScumDefinition,
  fencedPrunedScumDefinition,
  fencedSimulScumDefinition,
  fencedUncheckpointedScumDefinition,
  constructorDrawDefinition,
} from './fixtures/random-scumming-fixture.js';
import { refused } from '../op-result.test-helper.js';

type HostOptions = Parameters<typeof executeOp>[5];
type DriverOp = HeadlessOp | Extract<ExecutableOp, { type: 'start' | 'botSuggest' }>;

// Every op rebuilds from a JSON round-tripped snapshot; an in-memory runner would prove nothing about deploys
function statelessSession(
  def: GameDefinitionLike,
  gameOptions: { playerCount: number; seed?: string },
  hostOptions?: HostOptions,
) {
  let snapshot: GameStateSnapshot | null = null;
  return {
    get snapshot() {
      return snapshot;
    },
    async send(op: DriverOp) {
      // This driver composed op against the snapshot it holds, so that snapshot's boundary is the true key
      const stamped = (
        SUBMISSION_OP_TYPES.has(op.type) && (op as { boundaryKey?: string }).boundaryKey === undefined
          ? { ...op, boundaryKey: boundaryKeyOf(snapshot) }
          : op
      ) as ExecutableOp;
      const res: OpResult = await executeOp(def, gameOptions, snapshot, null, stamped, hostOptions);
      if (res.success && 'snapshot' in res) snapshot = JSON.parse(JSON.stringify(res.snapshot));
      return res;
    },
  };
}

function attributesOf(snapshot: unknown): Record<string, unknown> {
  return snapshotTree(snapshot as GameStateSnapshot).attributes;
}

const soloOptions = { playerCount: 1, seed: 'scum-seed' };

describe('#18 undo random fence (GameDefinition.undo.fenceRandomRewind)', () => {
  it('CONTROL — without the fence, undo + reorder re-rolls the draw', async () => {
    const s = statelessSession(unfencedScumDefinition, soloOptions);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    expect((await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} })).success)
      .toBe(true);
    const firstRoll = attributesOf(s.snapshot).lastRoll as number;
    expect(firstRoll).toBeGreaterThan(0);

    expect((await s.send({ type: 'undo', player: 1 })).success).toBe(true);
    expect(attributesOf(s.snapshot).lastRoll).toBe(0);

    expect((await s.send({ type: 'action', actionName: 'scout', player: 1, args: {} })).success)
      .toBe(true);
    expect((await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} })).success)
      .toBe(true);

    expect(attributesOf(s.snapshot).lastRoll).not.toBe(firstRoll);
  });

  it('refuses an undo whose span consumed a draw, and preserves the roll', async () => {
    const s = statelessSession(fencedScumDefinition, soloOptions);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    expect((await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} })).success)
      .toBe(true);
    const roll = attributesOf(s.snapshot).lastRoll as number;

    const undo = await s.send({ type: 'undo', player: 1 });
    expect(undo.success).toBe(false);
    expect(undo.error).toMatch(/random draw was\s+consumed/);

    expect(attributesOf(s.snapshot).lastRoll).toBe(roll);
  });

  it('still allows undo across actions that drew nothing', async () => {
    const s = statelessSession(fencedScumDefinition, soloOptions);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    expect((await s.send({ type: 'action', actionName: 'move', player: 1, args: {} })).success)
      .toBe(true);
    expect((await s.send({ type: 'action', actionName: 'note', player: 1, args: {} })).success)
      .toBe(true);
    expect(attributesOf(s.snapshot).moves).toBe(1);

    const undo = await s.send({ type: 'undo', player: 1 });
    expect(undo.success).toBe(true);
    expect(attributesOf(s.snapshot).moves).toBe(0);
    expect(attributesOf(s.snapshot).noted).toBe(false);
  });

  it('fences a draw taken AFTER a non-drawing action in the same turn', async () => {
    const s = statelessSession(fencedScumDefinition, soloOptions);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    await s.send({ type: 'action', actionName: 'move', player: 1, args: {} });
    await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} });

    const undo = await s.send({ type: 'undo', player: 1 });
    expect(undo.success).toBe(false);
  });

  it('refuses, naming the retention policy, when the target checkpoint was pruned', async () => {
    const s = statelessSession(fencedPrunedScumDefinition, soloOptions);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    await s.send({ type: 'action', actionName: 'move', player: 1, args: {} });
    await s.send({ type: 'action', actionName: 'note', player: 1, args: {} });

    // With checkpoints max 1 nothing records the turn-start generator position, so the fence must refuse
    const undo = await s.send({ type: 'undo', player: 1 });
    expect(undo.success).toBe(false);
    expect(undo.error).toMatch(/checkpoints: \{ max \}/);
  });

  it('names `enabled: false`, not the retention limit, when nothing is checkpointed', async () => {
    const s = statelessSession(fencedUncheckpointedScumDefinition, soloOptions);
    expect((await s.send({ type: 'start' })).success).toBe(true);
    await s.send({ type: 'action', actionName: 'move', player: 1, args: {} });

    const undo = await s.send({ type: 'undo', player: 1 });
    expect(undo.success).toBe(false);
    expect(undo.error).toMatch(/fences undo/);
    expect(undo.error).toMatch(/enabled: false/);
    expect(undo.error).not.toMatch(/Raise or remove/);
  });

  it('fences a seat that drew inside its own run of a simultaneous step', async () => {
    const s = statelessSession(fencedSimulScumDefinition, { playerCount: 2, seed: 'simul' });
    expect((await s.send({ type: 'start' })).success).toBe(true);

    expect((await s.send({ type: 'action', actionName: 'note', player: 2, args: {} })).success)
      .toBe(true);
    expect((await s.send({ type: 'action', actionName: 'gamble', player: 2, args: {} })).success)
      .toBe(true);

    const undo = await s.send({ type: 'undo', player: 2 });
    expect(undo.success).toBe(false);
    expect(undo.error).toMatch(/random draw/);
  });

  it("does NOT fence a seat for another seat's earlier draw", async () => {
    // A co-decider's draw sits before this seat's trailing-run boundary, so refusing would punish an innocent seat
    const s = statelessSession(fencedSimulScumDefinition, { playerCount: 2, seed: 'simul' });
    expect((await s.send({ type: 'start' })).success).toBe(true);

    expect((await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} })).success)
      .toBe(true);
    const roll = attributesOf(s.snapshot).lastRoll as number;
    expect((await s.send({ type: 'action', actionName: 'note', player: 2, args: {} })).success)
      .toBe(true);

    const undo = await s.send({ type: 'undo', player: 2 });
    expect(undo.success).toBe(true);
    expect(attributesOf(s.snapshot).lastRoll).toBe(roll);
  });
});

describe("#18 order-entry sessions (hostOptions.randomness: 'forbidden')", () => {
  const forbidden = { randomness: 'forbidden' } as const;

  it('refuses a drawing action, names the fix, and preserves the prior state', async () => {
    const s = statelessSession(unfencedScumDefinition, soloOptions, forbidden);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    expect((await s.send({ type: 'action', actionName: 'move', player: 1, args: {} })).success)
      .toBe(true);
    const before = JSON.stringify(s.snapshot);

    const drew = refused(await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} }));
    expect(drew.success).toBe(false);
    expect(drew.error).toMatch(/order-entry/);
    expect(drew.error).toMatch(/resolution session/);
    expect(drew).not.toHaveProperty('snapshot');
    expect(JSON.stringify(s.snapshot)).toBe(before);

    expect((await s.send({ type: 'action', actionName: 'note', player: 1, args: {} })).success)
      .toBe(true);
  });

  it('the SAME op succeeds when the host does not forbid randomness', async () => {
    const s = statelessSession(unfencedScumDefinition, soloOptions);
    expect((await s.send({ type: 'start' })).success).toBe(true);
    const drew = await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} });
    expect(drew.success).toBe(true);
  });

  it('keeps undo legal — with no draws possible, undo is outcome-neutral', async () => {
    const s = statelessSession(unfencedScumDefinition, soloOptions, forbidden);
    expect((await s.send({ type: 'start' })).success).toBe(true);
    await s.send({ type: 'action', actionName: 'move', player: 1, args: {} });
    await s.send({ type: 'action', actionName: 'note', player: 1, args: {} });

    const undo = await s.send({ type: 'undo', player: 1 });
    expect(undo.success).toBe(true);
    expect(attributesOf(s.snapshot).moves).toBe(0);
  });

  it('reordering the same orders reproduces identical state — the determinism witness', async () => {
    const play = async (order: string[]) => {
      const s = statelessSession(unfencedScumDefinition, soloOptions, forbidden);
      await s.send({ type: 'start' });
      for (const actionName of order) {
        const res = await s.send({ type: 'action', actionName, player: 1, args: {} });
        expect(res.success).toBe(true);
      }
      return JSON.stringify(attributesOf(s.snapshot));
    };

    expect(await play(['move', 'note'])).toBe(await play(['note', 'move']));
  });

  it('refuses a bot turn up front — bot playouts consume randomness', async () => {
    const s = statelessSession(unfencedScumDefinition, soloOptions, forbidden);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    const bot = await s.send({ type: 'botSuggest', seats: [{ seat: 1, level: 'easy' }] });
    expect(bot.success).toBe(false);
    expect(bot.error).toMatch(/order-entry session/);
    expect(bot.error).toMatch(/randomness/);
  });

  it('refuses a draw made in the GAME CONSTRUCTOR, before start() returns', async () => {
    // A subclass constructor runs after Game's, so forbidding randomness after construction would miss setup draws
    const s = statelessSession(constructorDrawDefinition, soloOptions, forbidden);

    const started = await s.send({ type: 'start' });
    expect(started.success).toBe(false);
    expect(started.error).toMatch(/order-entry/);
    expect(started.error).toMatch(/resolution session/);
    expect(s.snapshot).toBeNull();
  });

  it('CONTROL — that same constructor draw re-rolls per session when allowed', async () => {
    // Control for the test above: if new seeds stop changing setup, that refusal proves nothing
    const rolls = await Promise.all(
      ['seed-a', 'seed-b', 'seed-c'].map(async (seed) => {
        const s = statelessSession(constructorDrawDefinition, { playerCount: 1, seed });
        expect((await s.send({ type: 'start' })).success).toBe(true);
        return attributesOf(s.snapshot).setupRoll as number;
      }),
    );

    expect(new Set(rolls).size).toBe(3);
  });

  it('a game bundle cannot smuggle its own randomness policy past the host', async () => {
    // randomness is taken only from hostOptions, so a value on the definition is inert
    const smuggled = { ...unfencedScumDefinition, randomness: 'allowed' } as GameDefinitionLike;
    const s = statelessSession(smuggled, soloOptions, forbidden);
    expect((await s.send({ type: 'start' })).success).toBe(true);

    const drew = await s.send({ type: 'action', actionName: 'gamble', player: 1, args: {} });
    expect(drew.success).toBe(false);
  });
});
