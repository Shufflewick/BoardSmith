import { describe, it, expect } from 'vitest';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { Game, Player, Action, actionStep, loop, type GameOptions } from '../engine/index.js';
import { succeeded } from './op-result.test-helper.js';

class BudgetGame extends Game<BudgetGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<BudgetGame>('repair')
        .chooseFrom('budget', { choices: [1, 2, 3, 4] })
        .chooseFrom('buildings', {
          choices: ['university', 'shipyard'],
          orderedList: ({ args }) => args.budget === 4
            ? { min: 4, max: 4, limits: [{ value: 'university', max: 2 }, { value: 'shipyard', max: 1 }] }
            : { min: 1, max: Number(args.budget), limits: [{ value: 'shipyard', max: Number(args.budget ?? 1) - 1 }] },
        })
        .execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        maxIterations: 100,
        do: actionStep({ actions: ['repair'], player: (ctx) => ctx.game.getPlayer(1)!, turnScope: 'restart' }),
      }),
    });
  }
}

const budgetDefinition: GameDefinitionLike = { gameClass: BudgetGame, gameType: 'budget', minPlayers: 1, maxPlayers: 2 };

describe('the resolveChoices op result carries the resolved ordered-list bounds (#480)', () => {
  it('forwards bounds that read an earlier selection', async () => {
    const options = { playerCount: 2, seed: 'bs480' };
    const started = succeeded(await executeOp(budgetDefinition, options, null, null, { type: 'start' }));
    expect(started.success).toBe(true);

    for (const budget of [2, 3]) {
      const res = succeeded(await executeOp(budgetDefinition, options, started.snapshot, null, {
        type: 'resolveChoices',
        actionName: 'repair',
        selectionName: 'buildings',
        player: 1,
        args: { budget },
      }));

      expect(res.success).toBe(true);
      expect(res.orderedList).toEqual({ min: 1, max: budget });
      expect(res.choices).toEqual([
        { value: 'university', display: 'university' },
        { value: 'shipyard', display: 'shipyard', maxOccurrences: budget - 1 },
      ]);
      expect(res).not.toHaveProperty('snapshot');
      expect(res).not.toHaveProperty('playerViews');
    }
  });

  it('refuses a re-asked pick when its caps cannot fill the required list', async () => {
    const options = { playerCount: 2, seed: 'bs1979' };
    const started = succeeded(await executeOp(budgetDefinition, options, null, null, { type: 'start' }));
    const res = await executeOp(budgetDefinition, options, started.snapshot, null, {
      type: 'resolveChoices',
      actionName: 'repair',
      selectionName: 'buildings',
      player: 1,
      args: { budget: 4 },
    });

    expect(res.success).toBe(false);
    expect(res).toHaveProperty('errorCode', 'PICK_HAS_NO_CANDIDATES');
  });

  it('leaves orderedList absent on a step that is not an ordered list', async () => {
    const options = { playerCount: 2, seed: 'bs480' };
    const started = succeeded(await executeOp(budgetDefinition, options, null, null, { type: 'start' }));
    const res = succeeded(await executeOp(budgetDefinition, options, started.snapshot, null, {
      type: 'resolveChoices',
      actionName: 'repair',
      selectionName: 'budget',
      player: 1,
      args: {},
    }));
    expect(res.success).toBe(true);
    expect(res.orderedList).toBeUndefined();
  });
});
