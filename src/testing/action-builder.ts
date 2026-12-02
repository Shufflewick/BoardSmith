import type { TestGame } from './test-game.js';

/**
 * Fluent builder for driving multi-step and dependent-selection actions in tests.
 *
 * Choices come from `game.getSelectionChoices()`, so a selection whose choices
 * depend on earlier selections sees them.
 */
export class ActionBuilder {
  private readonly _testGame: TestGame;
  private readonly _actionName: string;
  private readonly _seat: number;
  private _args: Record<string, unknown> = {};

  constructor(testGame: TestGame, actionName: string, seat: number) {
    this._testGame = testGame;
    this._actionName = actionName;
    this._seat = seat;
  }

  /**
   * Get the enabled choices for a selection.
   *
   * Returns only choices with `disabled === false`, so a test cannot select an
   * invalid value. Args from earlier `select()` calls are passed to the engine,
   * so dependent selections see the upstream values.
   *
   * @returns The choice values, not AnnotatedChoice wrappers
   */
  getChoices(selectionName: string): unknown[] {
    const player = this._testGame.getPlayer(this._seat);
    return this._testGame.game
      .getSelectionChoices(this._actionName, selectionName, player, this._args)
      .filter(c => c.disabled === false)
      .map(c => c.value);
  }

  /** Set a selection's value (a key in the action args). Returns `this` for chaining. */
  select(selectionName: string, value: unknown): this {
    this._args = { ...this._args, [selectionName]: value };
    return this;
  }

  /**
   * Execute the action with the accumulated args through {@link TestGame.doAction}.
   *
   * @throws {ActionExecutionError} When the action fails, naming the action and
   *   seat and including a `debugActionAvailability` trace.
   */
  execute(): void {
    this._testGame.doAction(this._seat, this._actionName, this._args);
  }

  /** Return a shallow copy of the accumulated selection values without executing. */
  buildArgs(): Record<string, unknown> {
    return { ...this._args };
  }
}
