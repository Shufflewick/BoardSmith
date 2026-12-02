import { describe, expect, it } from 'vitest';

import {
  Action,
  Game,
  Player,
  actionStep,
  loop,
  type GameOptions,
} from '../../engine/index.js';
import { GameRunner } from '../../runtime/index.js';
import { executeOp, type GameDefinitionLike } from '../stateless-ops.js';
import { PickHandler } from '../pick-handler.js';
import { buildPlayerState } from '../utils.js';
import { createHeadlessSession } from '../../testing/headless-session.js';
import type { PlayerGameState } from '../types.js';
import { succeeded } from '../op-result.test-helper.js';

class PickGame extends Game<PickGame, Player> {
  moves = 0;
  pairs: Array<[string, string]> = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<PickGame>('move').execute((_args, ctx) => {
        ctx.game.moves += 1;
      }),
    );
    this.registerAction(
      Action.create<PickGame>('pair')
        .chooseFrom('first', { choices: ['a', 'b'] })
        .chooseFrom('second', { choices: ['c', 'd'] })
        .execute((args, ctx) => {
          ctx.game.pairs.push([args.first as string, args.second as string]);
        }),
    );
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        while: (ctx) => !ctx.game.isFinished(),
        do: actionStep({
          actions: ['move', 'pair'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
        }),
      }),
    });
  }
}

function pickDefinition(max: number): GameDefinitionLike {
  return {
    gameClass: PickGame,
    gameType: `pick-max-${max}`,
    minPlayers: 1,
    maxPlayers: 1,
    checkpoints: { max },
  };
}

type Step =
  | { kind: 'action'; actionName: 'move' }
  | { kind: 'pick'; selectionName: 'first' | 'second'; value: string };

// Pick-completed action first: max 1 held the turn start when stale; max 3 goes stale on the second pair
const SCRIPT: Step[] = [
  { kind: 'pick', selectionName: 'first', value: 'a' },
  { kind: 'pick', selectionName: 'second', value: 'c' },
  { kind: 'action', actionName: 'move' },
  { kind: 'pick', selectionName: 'first', value: 'b' },
  { kind: 'pick', selectionName: 'second', value: 'd' },
  { kind: 'action', actionName: 'move' },
];

interface Observed {
  returned?: boolean;
  broadcast: boolean;
  undoSucceeded: boolean;
}

function canUndoOf(state: PlayerGameState | undefined): boolean {
  expect(typeof state?.canUndo, 'the state carries canUndo').toBe('boolean');
  return state?.canUndo === true;
}

async function observeStateless(max: number, upTo: number): Promise<Observed> {
  const session = createHeadlessSession(pickDefinition(max), { playerCount: 1, seed: 'pick-385' });
  await session.start();
  let returned: PlayerGameState | undefined;
  for (const step of SCRIPT.slice(0, upTo)) {
    const res =
      step.kind === 'action'
        ? await session.send(1, { type: 'action', actionName: step.actionName, player: 1, args: {} })
        : await session.send(1, {
            type: 'selectionStep',
            actionName: 'pair',
            selectionName: step.selectionName,
            value: step.value,
            player: 1,
          });
    returned = (succeeded(res).playerViews[0] as { state: PlayerGameState }).state;
  }
  const broadcast = (session.broadcasts.at(-1) as Array<{ state: PlayerGameState }>)[0].state;
  const undo = await session.send(1, { type: 'undo', player: 1 });
  return { returned: canUndoOf(returned), broadcast: canUndoOf(broadcast), undoSucceeded: undo.success };
}

async function observePickHandler(max: number, upTo: number): Promise<Observed> {
  const def = pickDefinition(max);
  const runner = new GameRunner<PickGame>({
    GameClass: PickGame,
    gameType: def.gameType,
    gameOptions: { playerCount: 1, playerNames: ['Solo'], seed: 'pick-385' },
    checkpoints: { max },
  });
  runner.start();
  const handler = new PickHandler(runner);
  let pending: Record<string, unknown> | null = null;
  for (const step of SCRIPT.slice(0, upTo)) {
    if (step.kind === 'action') {
      const res = runner.performAction(step.actionName, 1, {});
      expect(res.success, res.error).toBe(true);
    } else {
      const res = await handler.processSelectionStep(1, step.selectionName, step.value, 'pair', undefined, pending);
      expect(res.success, res.error).toBe(true);
      pending = res.pendingState;
    }
  }
  const snapshot = runner.getSnapshot();
  const broadcast = buildPlayerState(runner, 1, { includeActionMetadata: true });
  const undo = await executeOp(def, { playerCount: 1, seed: 'pick-385' }, snapshot, pending, { type: 'undo', player: 1 });
  return { broadcast: canUndoOf(broadcast), undoSucceeded: undo.success };
}

const STEPS = SCRIPT.map((_, i) => i + 1);

describe.each([
  ['stateless executor', observeStateless],
  ['stateless PickHandler', observePickHandler],
])('#385: canUndo after each step agrees everywhere (%s)', (_path, observe) => {
  describe.each([1, 2, 3])('checkpoints: { max: %i }', (max) => {
    it.each(STEPS)('after step %i, the returned state, the broadcast and the undo agree', async (upTo) => {
      const seen = await observe(max, upTo);
      if (seen.returned !== undefined) expect(seen.returned, 'returned vs broadcast').toBe(seen.broadcast);
      expect(seen.undoSucceeded, 'offered vs undo outcome').toBe(seen.broadcast);
    });
  });
});
