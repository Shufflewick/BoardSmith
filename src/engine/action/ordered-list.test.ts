import { describe, it, expect, beforeEach } from 'vitest';
import { withDevLog } from './dev-log.test-helper.js';
import { Game, Player, Action } from '../index.js';
import { ActionExecutor } from './action.js';
import type { Selection } from '../index.js';
import { buildPickMetadata } from '../element/action-metadata.js';

class TestGame extends Game<TestGame, Player> {}

describe('orderedList — an ordered, repeatable list of choices (#249)', () => {
  let game: TestGame;
  let executor: ActionExecutor;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2 });
    executor = new ActionExecutor(game);
  });

  const check = (
    selection: Selection,
    value: unknown,
    args: Record<string, unknown> = {}
  ) => executor.validateSelection(selection, value, game.getPlayer(1)!, args);

  const repairs = () =>
    Action.create<TestGame>('repair')
      .chooseFrom('buildings', {
        choices: ['university', 'shipyard'],
        orderedList: { min: 0, max: 3 },
      })
      .execute(() => {});

  it('rejects a capped identity before game validation while other choices can repeat', () => {
    const validated: unknown[] = [];
    const action = Action.create<TestGame>('allocate')
      .chooseFrom('hits', {
        choices: ['militia', 'merc'],
        orderedList: { min: 4, max: 4, limits: [{ value: 'militia', max: 1 }] },
        validate: hits => { validated.push(hits); return true; },
      })
      .execute(() => {});

    expect(check(action.selections[0], ['merc', 'militia', 'militia', 'merc']).errors)
      .toEqual(['Selection "hits" allows at most 1 occurrence(s) of this choice.']);
    expect(validated).toEqual([]);
    const legal = ['merc', 'militia', 'merc', 'merc'];
    expect(check(action.selections[0], legal).valid).toBe(true);
    expect(validated).toEqual([legal]);
  });

  it('does not offer an action whose caps cannot fill its required list', () => {
    const action = Action.create<TestGame>('allocate')
      .chooseFrom('hits', {
        choices: ['militia', 'merc', 'merc'],
        orderedList: { min: 3, max: 3, limits: [{ value: 'militia', max: 1 }, { value: 'merc', max: 1 }] },
      })
      .execute(() => {});

    expect(executor.isActionAvailable(action, game.getPlayer(1)!)).toBe(false);
  });

  it('ACCEPTS a repeated identity, which multiSelect refuses', () => {
    const result = check(repairs().selections[0], ['university', 'university']);

    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('leaves an ordinary multiSelect refusing the same submission, unchanged', () => {
    const action = Action.create<TestGame>('repair')
      .chooseFrom('buildings', {
        choices: ['university', 'shipyard'],
        multiSelect: { min: 0, max: 3 },
      })
      .execute(() => {});

    const result = check(action.selections[0], ['university', 'university']);

    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('duplicate');
  });

  it('counts ENTRIES against max, not distinct identities', () => {
    const result = check(repairs().selections[0], ['university', 'university', 'shipyard', 'university']);

    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('at most 3');
  });

  it('refuses an over-long list on its length alone, matching none of its entries (#776)', () => {
    const { result, log } = withDevLog(() =>
      check(repairs().selections[0], Array.from({ length: 1000 }, () => 'observatory')),
    );

    expect(result.errors).toEqual(['Selection "buildings" requires at most 3 choices, got 1000']);
    expect(log).not.toContain('observatory');
  });

  it('counts ENTRIES against min, so repeats DO satisfy a lower bound', () => {
    const action = Action.create<TestGame>('repair')
      .chooseFrom('buildings', {
        choices: ['university', 'shipyard'],
        orderedList: { min: 2 },
      })
      .execute(() => {});

    expect(
      check(action.selections[0], ['university', 'university']).valid
    ).toBe(true);

    const short = check(action.selections[0], ['university']);
    expect(short.valid).toBe(false);
    expect(short.errors.join(' ')).toContain('at least 2');
  });

  it('checks EVERY occurrence against the current authoritative choice set', () => {
    const { result, log } = withDevLog(() =>
      check(repairs().selections[0], ['university', 'observatory', 'university']),
    );

    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('That choice is no longer available');
    expect(log).toContain('"observatory"');
  });

  it('refuses a repeated occurrence of a DISABLED choice, every time it appears', () => {
    const action = Action.create<TestGame>('repair')
      .chooseFrom('buildings', {
        choices: ['university', 'shipyard'],
        orderedList: { max: 3 },
        disabled: (choice) => (choice === 'shipyard' ? 'Already at full condition.' : false),
      })
      .execute(() => {});

    const result = check(action.selections[0], ['university', 'shipyard']);

    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('Already at full condition.');
  });

  it('refuses a bare value: a list selection is a list, never a shorthand for one entry', () => {
    const result = check(repairs().selections[0], 'university');

    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('expected an array');
  });

  it('resolves a FUNCTION form against the arguments bound so far', () => {
    const action = Action.create<TestGame>('repair')
      .chooseFrom('budget', { choices: [1, 2] })
      .chooseFrom('buildings', {
        choices: ['university'],
        orderedList: (ctx) => ({ min: 1, max: Number(ctx.args.budget) }),
      })
      .execute(() => {});

    const withinBudget = check(action.selections[1], ['university', 'university'], { budget: 2 });
    expect(withinBudget.valid).toBe(true);

    const overBudget = check(action.selections[1], ['university', 'university'], { budget: 1 });
    expect(overBudget.valid).toBe(false);
    expect(overBudget.errors.join(' ')).toContain('at most 1');
  });

  it('takes a number as shorthand for "up to N entries"', () => {
    const action = Action.create<TestGame>('repair')
      .chooseFrom('buildings', { choices: ['university'], orderedList: 2 })
      .execute(() => {});

    expect(
      check(action.selections[0], ['university', 'university']).valid
    ).toBe(true);
    expect(
      check(action.selections[0], ['university', 'university', 'university']).valid
    ).toBe(false);
  });

  it('hands the execute handler the list in the ORDER it was submitted, repeats intact', () => {
    const seen: string[][] = [];
    const action = Action.create<TestGame>('repair')
      .chooseFrom('buildings', {
        choices: ['university', 'shipyard'],
        orderedList: { min: 1, max: 4 },
      })
      .execute((args) => {
        seen.push([...args.buildings]);
      });
    game.registerAction(action);

    const result = game.performAction('repair', game.getPlayer(1)!, {
      buildings: ['shipyard', 'university', 'shipyard'],
    });

    expect(result.success).toBe(true);
    expect(seen).toEqual([['shipyard', 'university', 'shipyard']]);
  });

  it('REFUSES an action that declares both multiSelect and orderedList', () => {
    expect(() =>
      Action.create<TestGame>('repair').chooseFrom('buildings', {
        choices: ['university'],
        multiSelect: 2,
        orderedList: 2,
      })
    ).toThrow(/multiSelect.*orderedList|orderedList.*multiSelect/);
  });

  it('puts the bounds on the pick metadata a host serializes, max omitted when unbounded', () => {
    const bounded = buildPickMetadata(game, game.getPlayer(1)!, 'repair', repairs().selections[0]);
    expect(bounded.orderedList).toEqual({ min: 0, max: 3 });
    expect(bounded.multiSelect).toBeUndefined();

    const unbounded = Action.create<TestGame>('repair')
      .chooseFrom('buildings', { choices: ['university'], orderedList: { min: 1 } })
      .execute(() => {});
    const pick = buildPickMetadata(game, game.getPlayer(1)!, 'repair', unbounded.selections[0]);

    // Infinity serializes as null, which the panel read as a cap of nothing, so max is omitted.
    expect(pick.orderedList).toEqual({ min: 1 });
    expect('max' in (pick.orderedList as object)).toBe(false);
  });
});
