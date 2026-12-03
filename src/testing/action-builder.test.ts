import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
  type FlowContext,
} from '../engine/index.js';
import { createTestGame, TestGame } from './test-game.js';
import { ActionBuilder } from './action-builder.js';

class SelectionBuilderGame extends Game<SelectionBuilderGame, Player> {
  moves = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create<SelectionBuilderGame>('categorize')
        .chooseFrom('category', {
          choices: ['A', 'B'],
          disabled: (choice: string) =>
            choice === 'B' ? 'Category B is reserved' : false,
        })
        .chooseFrom('item', {
          choices: (ctx) =>
            (ctx.args.category as string) === 'A' ? [10, 20, 30] : [40, 50],
        })
        .execute((args, ctx) => {
          ctx.game.moves += 1;
          return { success: true };
        }),
    );

    this.setFlow({
      root: loop({
        while: (ctx) =>
          ctx.game.moves < 3,
        maxIterations: 20,
        do: eachPlayer({
          do: actionStep({ actions: ['categorize'] }),
        }),
      }),
    });
  }
}

function makeFixture(): TestGame<SelectionBuilderGame> {
  return createTestGame(SelectionBuilderGame, {
    playerCount: 2,
    seed: 'action-builder-test',
  });
}

describe('ActionBuilder — TEST-05: enabled-only choices', () => {
  it('getChoices() returns only choices where disabled === false', () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1);

    const choices = builder.getChoices('category');

    expect(choices).toEqual(['A']);
    expect(choices).not.toContain('B');
  });

  it('getChoices() returns choice VALUES, not AnnotatedChoice wrappers', () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1);

    const choices = builder.getChoices('category');

    for (const c of choices) {
      expect(typeof c).toBe('string');
    }
  });
});

describe('ActionBuilder — TEST-05: dependent selection', () => {
  it("getChoices('item') after select('category','A') returns A-specific items", () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1);

    builder.select('category', 'A');
    const items = builder.getChoices('item');

    expect(items).toEqual([10, 20, 30]);
  });

  it("getChoices('item') without prior select reflects empty-args state from engine", () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1);

    const itemsNoCategory = builder.getChoices('item');
    expect(itemsNoCategory).toEqual([40, 50]);

    builder.select('category', 'A');
    const itemsWithCategory = builder.getChoices('item');
    expect(itemsWithCategory).toEqual([10, 20, 30]);
  });
});

describe('ActionBuilder — TEST-05: execute success', () => {
  it('execute() performs the action and advances game state', () => {
    const testGame = makeFixture();
    const movesBefore = testGame.game.moves;

    new ActionBuilder(testGame, 'categorize', 1)
      .select('category', 'A')
      .select('item', 10)
      .execute();

    expect(testGame.game.moves).toBe(movesBefore + 1);
  });

  it('select() is fluent and returns the same ActionBuilder instance', () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1);

    const result = builder.select('category', 'A');

    expect(result).toBe(builder);
  });
});

describe('ActionBuilder — TEST-05: execute error', () => {
  it('execute() throws an Error when the action fails', () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1);

    expect(() => builder.execute()).toThrow(Error);
  });

  it('execute() error message names the action and seat', () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1);

    let caught: Error | undefined;
    try {
      builder.execute();
    } catch (e) {
      caught = e as Error;
    }

    expect(caught).toBeDefined();
    expect(caught!.message).toContain('categorize');
    expect(caught!.message).toContain('1');
  });
});

describe('ActionBuilder — TEST-05: buildArgs()', () => {
  it('buildArgs() returns accumulated selection values as a Record', () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1)
      .select('category', 'A')
      .select('item', 10);

    const args = builder.buildArgs();

    expect(args).toEqual({ category: 'A', item: 10 });
  });

  it('buildArgs() returns a shallow copy — mutations do not affect internal state', () => {
    const testGame = makeFixture();
    const builder = new ActionBuilder(testGame, 'categorize', 1)
      .select('category', 'A');

    const args = builder.buildArgs();
    args['extra'] = 'mutation';

    const args2 = builder.buildArgs();
    expect(args2).not.toHaveProperty('extra');
  });

  it('buildArgs() does NOT execute the action', () => {
    const testGame = makeFixture();
    const movesBefore = testGame.game.moves;

    new ActionBuilder(testGame, 'categorize', 1)
      .select('category', 'A')
      .select('item', 10)
      .buildArgs();

    expect(testGame.game.moves).toBe(movesBefore);
  });
});

describe('ActionBuilder — TEST-05: factory', () => {
  it('testGame.action(name, seat) returns an ActionBuilder instance', () => {
    const testGame = makeFixture();

    const builder = testGame.action('categorize', 1);

    expect(builder).toBeInstanceOf(ActionBuilder);
  });

  it('testGame.action() factory produces a builder that works end-to-end', () => {
    const testGame = makeFixture();
    const movesBefore = testGame.game.moves;

    testGame.action('categorize', 1)
      .select('category', 'A')
      .select('item', 20)
      .execute();

    expect(testGame.game.moves).toBe(movesBefore + 1);
  });
});
