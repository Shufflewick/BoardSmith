// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { ref, nextTick } from 'vue';
import {
  Game,
  Player,
  Action,
  actionStep,
  loop,
  type GameOptions,
} from '../../engine/index.js';
import { executeOp, type GameDefinitionLike, type OpResultFor } from '../../session/stateless-ops.js';
import { boundaryKeyOf } from '../../session/testing/boundary-stamp.js';
import type { GameStateSnapshot } from '../../engine/utils/index.js';
import { shapeResult } from '../../cli/dev-host/bridge.js';
import { useActionController } from './useActionController.js';
import type { EnrichedActionMetadata, ControllerActionResult, PickStepResponse, PickChoicesResult } from './useActionControllerTypes.js';

const CARTOGRAPHY = { sectors: ['a1', 'b2', 'c3'], gps: false };
const NARRATION = 'You recall the shape of the coastline.';

async function flush(n = 6): Promise<void> {
  for (let i = 0; i < n; i++) {
    await nextTick();
    await Promise.resolve();
  }
}

class ReportingGame extends Game<ReportingGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('viewMap').execute(() => ({
        success: true,
        data: { cartography: CARTOGRAPHY },
        message: NARRATION,
      }))
    );

    this.registerAction(
      Action.create('survey').execute(() => ({ success: true, followUp: { action: 'scout' } }))
    );

    this.registerAction(
      Action.create('chart')
        .chooseFrom('sector', { choices: ['a1', 'b2', 'c3'] })
        .execute(() => ({ success: true }))
    );

    this.registerAction(
      Action.create('scout')
        .condition({ 'only as a follow-up': () => false })
        .chooseFrom('sector', { choices: ['a1', 'b2', 'c3'] })
        .execute((args: Record<string, unknown>) => ({
          success: true,
          data: { report: `scouted ${args.sector as string}` },
          message: NARRATION,
        }))
    );

    this.setFlow(
      {
        root: loop({
          maxIterations: 1000,
          do: actionStep({
            actions: ['viewMap', 'survey', 'chart'],
            player: (ctx) => ctx.game.getPlayer(1)!,
            repeatUntil: () => false,
          }),
        }),
      }
    );
  }
}

const gameDef: GameDefinitionLike = {
  gameClass: ReportingGame,
  gameType: 'reporting',
  minPlayers: 1,
  maxPlayers: 2,
};

const gameOptions = { playerCount: 2, seed: 'bug-017-client' };

interface PlayerView {
  flowState?: { availableActions?: string[] };
  state?: { actionMetadata?: Record<string, EnrichedActionMetadata> };
}

function createHost() {
  let snapshot: GameStateSnapshot | null = null;
  let pendingState: Record<string, unknown> | null = null;

  const availableActions = ref<string[]>([]);
  const actionMetadata = ref<Record<string, EnrichedActionMetadata> | undefined>(undefined);

  function absorb(result: OpResultFor<'start' | 'action' | 'selectionStep'>): void {
    if (!result.success) return;
    snapshot = result.snapshot;
    // Only a selection step leaves pendingState behind; absorbing it on every op keeps the next op well-formed.
    pendingState = 'pendingState' in result ? result.pendingState : null;

    const views = result.playerViews as PlayerView[];
    const seatOne = views[0];
    if (!seatOne) return;
    availableActions.value = seatOne.flowState?.availableActions ?? [];
    actionMetadata.value = seatOne.state?.actionMetadata;
  }

  return {
    availableActions,
    actionMetadata,
    async start(): Promise<void> {
      const result = await executeOp(gameDef, gameOptions, null, null, { type: 'start' });
      absorb(result);
    },
    async sendAction(actionName: string, args: Record<string, unknown>): Promise<ControllerActionResult> {
      const result = await executeOp(gameDef, gameOptions, snapshot, pendingState, {
        type: 'action',
        actionName,
        player: 1,
        args,
        boundaryKey: boundaryKeyOf(snapshot),
      });
      absorb(result);
      return shapeResult('action', result) as unknown as ControllerActionResult;
    },
    async pickStep(
      player: number,
      selectionName: string,
      value: unknown,
      actionName: string,
      initialArgs?: Record<string, unknown>,
    ): Promise<PickStepResponse> {
      const result = await executeOp(gameDef, gameOptions, snapshot, pendingState, {
        type: 'selectionStep',
        actionName,
        player,
        selectionName,
        value: value as {} | null,
        initialArgs,
        boundaryKey: boundaryKeyOf(snapshot),
      });
      absorb(result);
      return shapeResult('selectionStep', result) as unknown as PickStepResponse;
    },
    async fetchPickChoices(
      actionName: string,
      selectionName: string,
      player: number,
      currentArgs: Record<string, unknown>,
    ): Promise<PickChoicesResult> {
      const result = await executeOp(gameDef, gameOptions, snapshot, pendingState, {
        type: 'resolveChoices',
        actionName,
        selectionName,
        player,
        args: currentArgs,
      });
      return shapeResult('resolveChoices', result) as unknown as PickChoicesResult;
    },
  };
}

function createController(host: ReturnType<typeof createHost>) {
  return useActionController({
    sendAction: host.sendAction,
    availableActions: host.availableActions,
    actionMetadata: host.actionMetadata,
    isMyTurn: ref(true),
    playerSeat: ref(1),
    fetchPickChoices: host.fetchPickChoices,
    pickStep: host.pickStep,
    autoFill: false,
  });
}

describe('BUG-017 — an action result reaches the board on every transport', () => {
  it('single-step: execute() returns data and publishes lastActionResult', async () => {
    const host = createHost();
    await host.start();
    const controller = createController(host);
    await flush();

    const result = await controller.execute('viewMap', {});

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ cartography: CARTOGRAPHY });
    expect(result.message).toBe(NARRATION);

    expect(controller.lastActionResult.value).toEqual({
      action: 'viewMap',
      seat: 1,
      result,
    });
  });

  it('held follow-up: fill() completes the action and publishes its data', async () => {
    const host = createHost();
    await host.start();
    const controller = createController(host);
    await flush();

    await controller.execute('survey', {});
    await flush();

    expect(controller.currentAction.value).toBe('scout');
    expect(controller.pendingOnServer.value).toBe(true);

    const filled = await controller.fill('sector', 'b2');
    expect(filled).toEqual({ valid: true });

    expect(controller.lastActionResult.value?.action).toBe('scout');
    expect(controller.lastActionResult.value?.seat).toBe(1);
    expect(controller.lastActionResult.value?.result.success).toBe(true);
    expect(controller.lastActionResult.value?.result.data).toEqual({ report: 'scouted b2' });
    expect(controller.lastActionResult.value?.result.message).toBe(NARRATION);
  });

  it('publishes a fresh object per resolution, so a watcher sees repeats', async () => {
    const host = createHost();
    await host.start();
    const controller = createController(host);
    await flush();

    await controller.execute('viewMap', {});
    const first = controller.lastActionResult.value;
    await controller.execute('viewMap', {});
    const second = controller.lastActionResult.value;

    // A ref holding the same object would not re-fire a watcher, so the second recall must be a new object.
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
  });

  it('publishes failures too, so a board is never left reading a stale result', async () => {
    const host = createHost();
    await host.start();
    const controller = createController(host);
    await flush();

    await controller.execute('viewMap', {});
    expect(controller.lastActionResult.value?.result.success).toBe(true);

    const failed = await controller.execute('chart', { sector: 'nowhere' });
    expect(failed.success).toBe(false);
    expect(controller.lastActionResult.value?.action).toBe('chart');
    expect(controller.lastActionResult.value?.result.success).toBe(false);
    expect(controller.lastActionResult.value?.result.data).toBeUndefined();
  });
});
