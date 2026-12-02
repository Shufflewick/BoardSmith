import { describe, it, expect } from 'vitest';

import { createTestWorld } from './test-world.js';
import { diffPlayerViews, type ViewDiffResult } from './view-diff.js';
import { codewordOf, keeperOf, vaultBundle } from './test-world.test-helper.js';
import type { Game } from '../engine/index.js';

function expectEachRoomAbsentFromTheOtherFrame(result: ViewDiffResult): void {
  expect(result.onlyInA).toContain('VaultWorld[0].vault-1');
  expect(result.onlyInB).toContain('VaultWorld[0].vault-2');
  expect(result.attributeDiffs).toEqual([]);
}

describe('diffPlayerViews across two seats of a world', () => {
  it('reports the other seat’s vault as absent rather than as a field that differs', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });
    await world.take(1, 'stash');

    expectEachRoomAbsentFromTheOtherFrame(await diffPlayerViews(world, 1, 2));

    await world.close();
  });

  it('never names either seat’s secret in the diff it reports', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });

    const described = (await diffPlayerViews(world, 1, 2)).describe();

    expect(described).not.toContain(codewordOf(1));
    expect(described).not.toContain(codewordOf(2));
    expect(described).not.toContain(keeperOf(1));

    await world.close();
  });

  it('says nothing about the room both seats can see, because they see it alike', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });
    await world.take(3, 'post');

    const result = await diffPlayerViews(world, 1, 2);

    expect(result.onlyInA).not.toContain('VaultWorld[0].commons');
    expect(result.onlyInB).not.toContain('VaultWorld[0].commons');
    expect(result.attributeDiffs.map((diff) => diff.path)).toEqual([]);

    await world.close();
  });

  it('answers the same for a pair of frames a caller captured itself', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });
    const a = await world.getPlayerView(1);
    const b = await world.getPlayerView(2);

    expectEachRoomAbsentFromTheOtherFrame(
      diffPlayerViews({ player: 1, state: a.state }, { player: 2, state: b.state }),
    );

    await world.close();
  });
});

describe('a world frame the engine made is trusted (#1181)', () => {
  it('passes a captured frame whose game attribute is shaped { seat, name }', async () => {
    const bundle = vaultBundle();
    const genesis = bundle.world.genesis!;
    const withHost = (game: Game) => {
      const roots = genesis(game);
      Object.assign(roots.commons!, { host: { seat: 1, name: 'Alice' } });
      return roots;
    };
    const world = await createTestWorld({
      definition: { ...bundle, world: { ...bundle.world, genesis: withHost } },
    });
    const a = await world.getPlayerView(1);
    const b = await world.getPlayerView(2);

    expect(() =>
      diffPlayerViews({ player: 1, state: a.state }, { player: 2, state: b.state }),
    ).not.toThrow();

    await world.close();
  });
});

describe('a subject whose frames have not arrived yet', () => {
  it('is refused with a sentence rather than diffed as two empty trees', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });

    // World frames arrive as promises; an unawaited diff of two undefined trees could never fail (#267).
    const unawaited = {
      getPlayerView: (seat: number) => world.getPlayerView(seat),
    };

    expect(() =>
      diffPlayerViews(unawaited as never, 1, 2),
    ).toThrow(/has not arrived yet|await/);

    await world.close();
  });
});
