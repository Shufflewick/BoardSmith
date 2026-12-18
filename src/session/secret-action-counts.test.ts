import { describe, it, expect } from 'vitest';
import { executeOp, type OpResult, type StateEnvelope } from './stateless-ops.js';
import { flowBoundaryKey, type BoundaryKeyState } from '../engine/index.js';
import { snapshotFlowState, type GameStateSnapshot } from '../engine/utils/index.js';
import { secretDeploymentDefinition } from './testing/fixtures/secret-deployment-fixture.js';
import { succeeded } from './op-result.test-helper.js';

// A start op refuses an outside element id key, so every run starts from one saved position (#447)
const options = { playerCount: 2, seed: 'bs449', elementIdKey: '0000000000000449' };
const statelessOptions = { playerCount: options.playerCount, seed: options.seed };
let dealtPosition: GameStateSnapshot | undefined;

async function statelessGame() {
  if (dealtPosition === undefined) {
    const dealt = succeeded(await executeOp(secretDeploymentDefinition, statelessOptions, null, null, { type: 'start' }));
    expect(dealt.success).toBe(true);
    dealtPosition = dealt.snapshot as GameStateSnapshot;
  }
  let last: StateEnvelope = succeeded(await executeOp(secretDeploymentDefinition, statelessOptions, null, null, { type: 'start' }, {
    seedSnapshot: dealtPosition,
  }));
  return {
    get last(): StateEnvelope {
      return last;
    },
    async act(seat: number, actionName: string): Promise<OpResult> {
      const res = await executeOp(secretDeploymentDefinition, options, last.snapshot, null, {
        type: 'action',
        actionName,
        player: seat,
        args: {},
        boundaryKey: flowBoundaryKey(snapshotFlowState(last.snapshot) as BoundaryKeyState),
      });
      if (res.success) last = res;
      return res;
    },
    async undo(seat: number): Promise<OpResult> {
      const res = await executeOp(secretDeploymentDefinition, options, last.snapshot, null, { type: 'undo', player: seat });
      if (res.success) last = res;
      return res;
    },
  };
}

interface Table {
  act(seat: number, actionName: string): Promise<{ success: boolean }>;
  undo(seat: number): Promise<{ success: boolean; error?: string }>;
}

async function seat1PlacesPacks(table: Table, packs: number): Promise<void> {
  for (let i = 0; i < packs; i++) expect((await table.act(1, 'placePack')).success).toBe(true);
}

async function expectSeat2RefusalBlindToSeat1(newTable: () => Promise<Table>): Promise<void> {
  const refusalAfter = async (packs: number) => {
    const table = await newTable();
    await seat1PlacesPacks(table, packs);
    expect((await table.act(2, 'burnPack')).success).toBe(true);
    const undo = await table.undo(2);
    expect(undo.success).toBe(false);
    return undo.error;
  };
  const none = await refusalAfter(0);
  expect(none).toContain('burnPack');
  expect(await refusalAfter(2)).toBe(none);
}

async function statelessSeenBySeat2AndSpectator(packs: number) {
  const game = await statelessGame();
  await seat1PlacesPacks(game, packs);
  expect((await game.act(2, 'done')).success).toBe(true);
  expect(game.last.playerViews[1]).toBeDefined();
  expect(game.last.spectatorView).toBeDefined();
  return {
    seat2: game.last.playerViews[1],
    spectator: game.last.spectatorView,
    meta: { isComplete: snapshotFlowState(game.last.snapshot)?.complete, winners: game.last.snapshot.winners },
  };
}

function sameGameId(value: unknown): string {
  return JSON.stringify(value).replace(/"gameInstanceId":"[^"]*"/g, '"gameInstanceId":"<game>"');
}

describe("a seat cannot count another seat's secret actions (#449)", () => {
  describe('stateless executor (platform and dev host)', () => {
    it("seat 2's view and the spectator view are the same whether seat 1 placed 0 or 2 secret packs", async () => {
      const none = await statelessSeenBySeat2AndSpectator(0);
      const two = await statelessSeenBySeat2AndSpectator(2);
      expect(sameGameId(two.seat2)).toBe(sameGameId(none.seat2));
      expect(sameGameId(two.spectator)).toBe(sameGameId(none.spectator));
      expect(two.meta).toEqual(none.meta);
    });

    it("the undo refusal seat 2 reads does not depend on seat 1's secret actions", async () => {
      await expectSeat2RefusalBlindToSeat1(statelessGame);
    });

    it('undo still takes back exactly the seat\'s own secret actions', async () => {
      const game = await statelessGame();
      expect((await game.act(1, 'placePack')).success).toBe(true);
      expect((await game.act(2, 'placePack')).success).toBe(true);
      expect((await game.act(2, 'placePack')).success).toBe(true);
      const seat2 = (game.last.playerViews[1] as { state: { canUndo?: boolean } }).state;
      expect(seat2.canUndo).toBe(true);
      expect((await game.undo(2)).success).toBe(true);
      const view = game.last.playerViews[1] as { state: { view: unknown } };
      expect(JSON.stringify(view.state.view)).toContain('"packs":0');
      const seat1 = game.last.playerViews[0] as { state: { view: unknown } };
      expect(JSON.stringify(seat1.state.view)).toContain('"packs":1');
    });
  });
});

describe("a seat is sent only its own available actions (#778)", () => {
  type Flow = { availableActions?: string[]; awaitingPlayers?: Array<{ playerIndex: number; availableActions?: string[] }> };
  const flowOf = (view: unknown) => (view as { flowState: Flow }).flowState;
  const actionsBySeat = (flow: Flow) => flow.awaitingPlayers?.map((p) => [p.playerIndex, p.availableActions]);

  it('in a simultaneous step and in the sequential step after it', async () => {
    const game = await statelessGame();
    expect((await game.act(2, 'signal')).success).toBe(true);
    const seatActions = ['placePack', 'burnPack', 'signal', 'done'];
    expect(actionsBySeat(flowOf(game.last.playerViews[0]))).toEqual([[1, seatActions], [2, undefined]]);
    expect(actionsBySeat(flowOf(game.last.playerViews[1]))).toEqual([[1, undefined], [2, seatActions]]);
    expect(actionsBySeat(flowOf(game.last.spectatorView))).toEqual([[1, undefined], [2, undefined]]);

    expect((await game.act(1, 'done')).success).toBe(true);
    expect((await game.act(2, 'done')).success).toBe(true);
    expect(flowOf(game.last.playerViews[0]).availableActions).toEqual(['battle']);
    expect(flowOf(game.last.playerViews[1])).not.toHaveProperty('availableActions');
    expect(flowOf(game.last.spectatorView)).not.toHaveProperty('availableActions');
  });
});
