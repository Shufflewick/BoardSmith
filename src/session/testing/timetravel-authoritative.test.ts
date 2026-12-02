import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { collectTurnsFixtureDefinition } from './fixtures/collect-turns-fixture.js';
import { succeeded } from '../op-result.test-helper.js';

type HeadlessTable = ReturnType<typeof createHeadlessSession>;

function viewChildIds(view: unknown, nodeName: string): number[] {
  const walk = (node: any): any => {
    if (node?.name === nodeName) return node;
    for (const c of node?.children ?? []) {
      const found = walk(c);
      if (found) return found;
    }
    return null;
  };
  const node = walk(view);
  return (node?.children ?? []).map((c: any) => c.id as number);
}

async function pass(session: HeadlessTable, seat: number): Promise<void> {
  succeeded(await session.send(seat, { type: 'action', actionName: 'pass', player: seat, args: {} }));
}

async function startAndCollect(): Promise<{ session: HeadlessTable; collectedId: number }> {
  const session = createHeadlessSession(collectTurnsFixtureDefinition, {
    playerCount: 2,
    playerNames: ['A', 'B'],
    seed: 't',
    // Full history: time travel reaches behind the current turn
    fullHistory: true,
  });
  await session.start();

  const explore = succeeded(await session.send(1, { type: 'action', actionName: 'explore', player: 1, args: {} }));

  const choices = succeeded(await session.send(1, {
    type: 'resolveChoices', actionName: 'collect', selectionName: 'item', player: 1, args: {},
  }));
  const collectedId = ((choices.validElements as Array<{ id: number }>) ?? [])[0].id;

  const collect = succeeded(await session.send(1, {
    type: 'selectionStep', player: 1, selectionName: 'item', value: collectedId,
    actionName: 'collect',
  }));
  expect(collect.actionComplete).toBe(true);
  expect(viewChildIds(session.playerState(1).view, 'held-1')).toContain(collectedId);

  return { session, collectedId };
}

async function buildSessionWithCollectedItem() {
  const built = await startAndCollect();
  await pass(built.session, 1);
  await pass(built.session, 2);
  await pass(built.session, 2);
  return built;
}

describe('time-travel across a pending mutation', () => {
  it('debugStateAt shows the collected equipment at the action count where it was picked up', async () => {
    const { session, collectedId } = await buildSessionWithCollectedItem();

    const before = succeeded(await session.send(1, { type: 'debugStateAt', actionIndex: 1, player: 1 }));
    expect(viewChildIds((before.historicalState as { view: unknown }).view, 'held-1')).not.toContain(collectedId);

    const after = succeeded(await session.send(1, { type: 'debugStateAt', actionIndex: 2, player: 1 }));
    expect(viewChildIds((after.historicalState as { view: unknown }).view, 'held-1')).toContain(collectedId);
  });

  it('debugStateDiff does not report the collected piece as added between two post-collect points', async () => {
    const { session, collectedId } = await buildSessionWithCollectedItem();

    const result = succeeded(await session.send(1, { type: 'debugStateDiff', fromIndex: 2, toIndex: 3, player: 1 }));
    const diff = result.diff as { added: number[]; removed: number[] };
    expect(diff.added).not.toContain(collectedId);
    expect(diff.removed).not.toContain(collectedId);

    const at2 = succeeded(await session.send(1, { type: 'debugStateAt', actionIndex: 2, player: 1 }));
    expect(viewChildIds((at2.historicalState as { view: unknown }).view, 'held-1')).toContain(collectedId);
  });

  it('debugRewind crosses a bookkeeping (unmarked) execute() and restores authoritatively', async () => {
    const { session, collectedId } = await buildSessionWithCollectedItem();

    succeeded(await session.send(1, { type: 'debugRewind', actionIndex: 2 }));

    expect(viewChildIds(session.playerState(1).view, 'held-1')).toContain(collectedId);
  });

  it('debugRewind restores the collected equipment when the target is the turn-ending action', async () => {
    const { session, collectedId } = await startAndCollect();

    await pass(session, 1);

    // A rewind to the current tip is refused, so take one more action to rewind from
    await pass(session, 2);

    succeeded(await session.send(1, { type: 'debugRewind', actionIndex: 3 }));
    expect(viewChildIds(session.playerState(1).view, 'held-1')).toContain(collectedId);
  });
});
