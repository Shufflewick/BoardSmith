import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  actionStep,
  loop,
  type GameOptions,
} from '../engine/index.js';
import { GameRunner } from '../runtime/runner.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';
import { shapeResult } from '../cli/dev-host/bridge.js';
import { succeeded } from './op-result.test-helper.js';

const CARTOGRAPHY = { sectors: ['a1', 'b2', 'c3'], gps: false };
const NARRATION = 'You recall the shape of the coastline.';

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
      Action.create('appraise')
        .chooseFrom('item', { choices: ['sword', 'shield'] })
        .chooseFrom('lens', { choices: ['coarse', 'fine'] })
        .execute((args: Record<string, unknown>) => ({
          success: true,
          data: { appraisal: `${args.item as string}:${args.lens as string}` },
          message: NARRATION,
        }))
    );

    this.setFlow(
      {
        root: loop({
          maxIterations: 1000,
          do: actionStep({
            actions: ['viewMap', 'appraise'],
            player: (ctx) => ctx.game.getPlayer(1)!,
            repeatUntil: () => false,
          }),
        }),
      }
    );
  }
}

const gameDef = {
  gameClass: ReportingGame,
  gameType: 'reporting',
  minPlayers: 1,
  maxPlayers: 2,
} satisfies GameDefinitionLike;

const gameOptions = { playerCount: 2, seed: 'bug-017' };

function makeRunner(): GameRunner<ReportingGame> {
  const runner = new GameRunner({
    GameClass: ReportingGame,
    gameType: 'reporting',
    gameOptions: { playerCount: 2, seed: 'bug-017' },
  });
  runner.start();
  return runner;
}

async function makeSession() {
  const session = createHeadlessSession(gameDef, { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'bug-017' });
  await session.start();
  return session;
}

describe('BUG-017 — ActionResult.data across layer boundaries', () => {
  describe('GameRunner.performAction', () => {
    it('returns data and message on ActionExecutionResult', () => {
      const runner = makeRunner();
      const result = runner.performAction('viewMap', 1, {});

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ cartography: CARTOGRAPHY });
      expect(result.message).toBe(NARRATION);
    });

    it('keeps data off the broadcast flowState and player views', () => {
      const runner = makeRunner();
      const result = runner.performAction('viewMap', 1, {});

      expect(JSON.stringify(result.flowState)).not.toContain('cartography');
      expect(JSON.stringify(runner.getAllPlayerViews())).not.toContain('cartography');
    });
  });

  describe('SnapshotSessionHost action op', () => {
    it('returns data and message to the acting seat, and publishes them to no seat', async () => {
      const session = await makeSession();
      const result = succeeded(await session.send(1, { type: 'action', actionName: 'viewMap', player: 1, args: {} }));

      expect(result.data).toEqual({ cartography: CARTOGRAPHY });
      expect(result.message).toBe(NARRATION);
      expect(JSON.stringify(session.broadcasts)).not.toContain('cartography');
      expect(JSON.stringify(session.spectatorViews)).not.toContain('cartography');
    });
  });

  describe('SnapshotSessionHost selectionStep op', () => {
    it('returns data and message on the step that completes the action', async () => {
      const session = await makeSession();
      const step = (selectionName: string, value: string) =>
        session.send(1, { type: 'selectionStep', player: 1, selectionName, value, actionName: 'appraise' });

      const mid = succeeded(await step('item', 'sword'));
      expect(mid.actionComplete).toBeFalsy();
      expect(mid.data).toBeUndefined();

      const done = succeeded(await step('lens', 'fine'));
      expect(done.actionComplete).toBe(true);
      expect(done.data).toEqual({ appraisal: 'sword:fine' });
      expect(done.message).toBe(NARRATION);
    });
  });

  describe('executeOp — the shape the executor returns over the wire', () => {
    it('action op carries data and message', async () => {
      const start = succeeded(await executeOp(gameDef, gameOptions, null, null, { type: 'start' }));
      expect(start.success).toBe(true);

      const result = succeeded(await executeOp(gameDef, gameOptions, start.snapshot, null, {
        type: 'action',
        actionName: 'viewMap',
        player: 1,
        args: {},
        boundaryKey: boundaryKeyOf(start.snapshot),
      }));

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ cartography: CARTOGRAPHY });
      expect(result.message).toBe(NARRATION);
    });

    it('selectionStep op carries data and message on the completing step', async () => {
      const start = succeeded(await executeOp(gameDef, gameOptions, null, null, { type: 'start' }));

      const step1 = succeeded(await executeOp(gameDef, gameOptions, start.snapshot, null, {
        type: 'selectionStep',
        actionName: 'appraise',
        player: 1,
        selectionName: 'item',
        value: 'shield',
        boundaryKey: boundaryKeyOf(start.snapshot),
      }));
      expect(step1.success).toBe(true);
      expect(step1.data).toBeUndefined();

      const step2 = succeeded(await executeOp(gameDef, gameOptions, step1.snapshot, step1.pendingState, {
        type: 'selectionStep',
        actionName: 'appraise',
        player: 1,
        selectionName: 'lens',
        value: 'fine',
        boundaryKey: boundaryKeyOf(step1.snapshot),
      }));

      expect(step2.actionComplete).toBe(true);
      expect(step2.data).toEqual({ appraisal: 'shield:fine' });
      expect(step2.message).toBe(NARRATION);
    });

    it('does not publish data into any seat\'s player view', async () => {
      const start = succeeded(await executeOp(gameDef, gameOptions, null, null, { type: 'start' }));
      const result = succeeded(await executeOp(gameDef, gameOptions, start.snapshot, null, {
        type: 'action',
        actionName: 'viewMap',
        player: 1,
        args: {},
        boundaryKey: boundaryKeyOf(start.snapshot),
      }));

      for (const view of result.playerViews as Array<{ flowState?: Record<string, unknown> }>) {
        expect(view.flowState?.data).toBeUndefined();
      }
      expect(JSON.stringify(result.playerViews)).not.toContain('cartography');
      expect(JSON.stringify(result.spectatorView ?? null)).not.toContain('cartography');
    });
  });

  describe('shapeResult — the dev-host response whitelist', () => {
    it('action responses keep data and message', async () => {
      const start = succeeded(await executeOp(gameDef, gameOptions, null, null, { type: 'start' }));
      const opResult = await executeOp(gameDef, gameOptions, start.snapshot, null, {
        type: 'action',
        actionName: 'viewMap',
        player: 1,
        args: {},
        boundaryKey: boundaryKeyOf(start.snapshot),
      });

      const shaped = shapeResult('action', opResult);

      expect(shaped.data).toEqual({ cartography: CARTOGRAPHY });
      expect(shaped.message).toBe(NARRATION);
    });

    it('selection_step responses keep data and message', async () => {
      const start = succeeded(await executeOp(gameDef, gameOptions, null, null, { type: 'start' }));
      const step1 = succeeded(await executeOp(gameDef, gameOptions, start.snapshot, null, {
        type: 'selectionStep',
        actionName: 'appraise',
        player: 1,
        selectionName: 'item',
        value: 'sword',
        boundaryKey: boundaryKeyOf(start.snapshot),
      }));
      const step2 = await executeOp(gameDef, gameOptions, step1.snapshot, step1.pendingState, {
        type: 'selectionStep',
        actionName: 'appraise',
        player: 1,
        selectionName: 'lens',
        value: 'coarse',
        boundaryKey: boundaryKeyOf(step1.snapshot),
      });

      const shaped = shapeResult('selectionStep', step2);

      expect(shaped.data).toEqual({ appraisal: 'sword:coarse' });
      expect(shaped.message).toBe(NARRATION);
    });
  });
});
