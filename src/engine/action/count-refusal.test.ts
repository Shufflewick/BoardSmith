/**
 * The count refusal lives in one place (#775): a count refusal names what was
 * counted (choices or elements).
 */
import { describe, it, expect } from 'vitest';
import { Game, Player, Action, Space, Piece } from '../index.js';
import { ActionExecutor } from './action.js';

class TestGame extends Game<TestGame, Player> {}

describe('one count refusal for every pick type (#775)', () => {
  const game = new TestGame({ playerCount: 2 });
  const board = game.create(Space<TestGame>, 'board');
  board.create(Piece<TestGame>, 'a');
  const executor = new ActionExecutor(game);

  it('names elements in an element count refusal and choices in a choice count refusal', () => {
    const elements = Action.create<TestGame>('take')
      .chooseElements('pieces', { elements: () => [...board.all(Piece)], multiSelect: { min: 2, max: 3 } })
      .execute(() => {});
    const choices = Action.create<TestGame>('pick')
      .chooseFrom('letters', { choices: ['p', 'q', 'r'], multiSelect: { min: 2, max: 3 } })
      .execute(() => {});
    const seat = game.getPlayer(1)!;
    const piece = board.first(Piece)!;

    expect(executor.validateSelection(elements.selections[0], [piece], seat, {}).errors)
      .toContain('Selection "pieces" requires at least 2 elements, got 1');
    expect(executor.validateSelection(choices.selections[0], ['p'], seat, {}).errors)
      .toContain('Selection "letters" requires at least 2 choices, got 1');
  });
});
