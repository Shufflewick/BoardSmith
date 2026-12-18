import { describe, it, expect } from 'vitest';
import { executeOp } from '../stateless-ops.js';
import { boundaryKeyOf } from './boundary-stamp.js';
import { ErrorCode } from '../../types/protocol.js';
import { sequenceFixtureDefinition } from './fixtures/sequence-fixture.js';
import { succeeded } from '../op-result.test-helper.js';
import { snapshotFlowState } from '../../engine/utils/index.js';

const gameOptions = { playerCount: 1, seed: 't' };

type FS =
  | {
      awaitingPlayers?: Array<{ playerIndex: number; availableActions: string[]; completed: boolean }>;
      availableActions?: string[];
    }
  | undefined;

function actionsFor(flowState: FS, seat: number): string[] | undefined {
  if (!flowState) return undefined;
  if (flowState.awaitingPlayers && flowState.awaitingPlayers.length > 0) {
    return flowState.awaitingPlayers.find((p) => p.playerIndex === seat)?.availableActions;
  }
  return flowState.availableActions;
}

describe('simultaneous-step action advancement survives snapshot round-trip', () => {
  it('chooseCamp advances to recruitFirstHero', async () => {
    const started = succeeded(await executeOp(sequenceFixtureDefinition, gameOptions, null, null, { type: 'start' }));
    expect(started.success).toBe(true);
    expect(actionsFor(snapshotFlowState(started.snapshot) as FS, 1)).toEqual(['chooseCamp']);

    const choices = succeeded(await executeOp(sequenceFixtureDefinition, gameOptions, started.snapshot, null, {
      type: 'resolveChoices',
      actionName: 'chooseCamp',
      player: 1,
      selectionName: 'site',
      args: {},
    }));
    expect(choices.success).toBe(true);
    const valid = (choices.validElements as Array<{ id: number }>) ?? [];
    expect(valid.length).toBeGreaterThan(0);
    const siteId = valid[0].id;

    const acted = succeeded(await executeOp(sequenceFixtureDefinition, gameOptions, started.snapshot, null, {
      type: 'action',
      actionName: 'chooseCamp',
      player: 1,
      args: { site: siteId },
      boundaryKey: boundaryKeyOf(started.snapshot),
    }));
    expect(acted.success).toBe(true);

    expect(actionsFor(snapshotFlowState(acted.snapshot) as FS, 1)).toEqual(['recruitFirstHero']);

    const view = (acted.playerViews as Array<{ state: { availableActions: string[] } }>)[0];
    expect(view.state.availableActions).toEqual(['recruitFirstHero']);

    const replayEmpty = await executeOp(sequenceFixtureDefinition, gameOptions, acted.snapshot, null, {
      type: 'action',
      actionName: 'chooseCamp',
      player: 1,
      args: {},
      // The current key, so the refusal is for availability, not staleness
      boundaryKey: boundaryKeyOf(acted.snapshot),
    });
    expect(replayEmpty.success).toBe(false);
    expect(replayEmpty.errorCode).not.toBe(ErrorCode.STALE_SUBMISSION);

    const after = await executeOp(sequenceFixtureDefinition, gameOptions, acted.snapshot, null, {
      type: 'action',
      actionName: 'recruitFirstHero',
      player: 1,
      args: {},
      boundaryKey: boundaryKeyOf(acted.snapshot),
    });
    expect(after.success).toBe(true);
  });
});
