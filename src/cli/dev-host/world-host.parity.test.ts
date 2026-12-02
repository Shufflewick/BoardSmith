import { describe, it, expect } from 'vitest';

import { seatView, worldBudgets } from '../../world/index.js';
import type { WorldHostClock } from '../../world/host/index.js';
import { createTestWorld, TEST_WORLD_EPOCH } from '../../testing/test-world.js';
import { vaultBundle, codewordOf } from '../../testing/test-world.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { LocalWorldHost } from './world-host.js';
import { openWorldStore, worldStorePath } from './world-store.js';

function pinnedClock(): WorldHostClock {
  return {
    now: () => TEST_WORLD_EPOCH,
    arm: () => {},
    yieldTurn: () => Promise.resolve(),
  };
}

async function hostFrame(
  seat: number,
): Promise<{ view: unknown; actions: unknown; elementIdKey: string }> {
  const budgets = worldBudgets();
  // Named, because temp-tree.test-helper asserts every caller keeps the path it was given.
  const dir = tempTree('bs-world-parity-');
  const store = openWorldStore(worldStorePath(dir), budgets);
  const sent: Array<Record<string, unknown>> = [];
  const host = new LocalWorldHost({
    definition: vaultBundle(),
    worldName: 'Vault World',
    seed: 'test-world',
    budgets,
    store,
    clock: pinnedClock(),
    send: (_clientId, message) => sent.push(message as Record<string, unknown>),
    isOpen: () => true,
  });
  await host.start();
  await host.handleMessage('c1', { type: 'hello' });
  await host.handleMessage('c1', { type: 'attach', seat });
  await host.handleMessage('c1', {
    type: 'action',
    requestId: 'r1',
    order: { id: 'order-1', at: TEST_WORLD_EPOCH },
    action: 'stash',
    args: {},
  });
  const elementIdKey = store.elementIdKey();
  await host.close();
  const last = (type: string): Record<string, unknown> | undefined =>
    [...sent].reverse().find((message) => message['type'] === type);
  const state = last('world_state');
  return {
    view: seatView(state?.['view'], state?.['placeholders'] as readonly number[]),
    actions: last('world_offers')?.['actions'],
    elementIdKey,
  };
}

describe('TestWorld projects exactly what the dev host sends', () => {
  it('answers the same state body and the same offers for the same world', async () => {
    const seat = 2;
    const host = await hostFrame(seat);

    const world = await createTestWorld({
      definition: vaultBundle(),
      seed: 'test-world',
      elementIdKey: host.elementIdKey,
      now: TEST_WORLD_EPOCH,
      // One socket is open on this seat and presence shapes offers, so the harness watches only it.
      watching: [seat],
    });
    await world.take(seat, 'stash');
    const harness = await world.getPlayerView(seat);

    expect(harness.view).toEqual(host.view);
    expect(harness.offers).toEqual(host.actions);

    expect(JSON.stringify(harness.state)).toContain(codewordOf(seat));
    expect(JSON.stringify(harness.state)).not.toContain(codewordOf(1));

    await world.close();
  });
});
