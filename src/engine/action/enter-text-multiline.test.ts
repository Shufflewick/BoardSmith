import { describe, it, expect } from 'vitest';

import { Action } from './action.js';
import { buildPickMetadata } from '../element/action-metadata.js';
import { Game } from '../element/game.js';
import { Player } from '../player/player.js';
import type { Selection, TextSelection } from './types.js';

class MultilinePlayer extends Player<any, any> {}

class MultilineGame extends Game<any, any> {
  static PlayerClass = MultilinePlayer;
}

function fixture(): { game: MultilineGame; player: MultilinePlayer } {
  const game = new MultilineGame({
    playerCount: 2,
    playerNames: ['Alice', 'Bob'],
    seed: 'enter-text-multiline',
  } as any);
  return { game, player: game.players[0] as MultilinePlayer };
}

function textSelectionOf(definition: { selections: Selection[] }): TextSelection {
  const selection = definition.selections[0]!;
  expect(selection.type).toBe('text');
  return selection as TextSelection;
}

describe('enterText({ multiline })', () => {
  it('records the request on the text selection', () => {
    const action = Action.create<any>('setDescription')
      .enterText('description', {
        prompt: 'Empire description',
        maxLength: 1000,
        multiline: true,
      })
      .execute(() => ({ success: true }));
    expect(textSelectionOf(action).multiline).toBe(true);
  });

  it('leaves it absent when the game did not ask for it', () => {
    // Absent rather than false, so an untouched declaration leaves every game's payload byte-identical.
    const action = Action.create<any>('setNickname')
      .enterText('nickname', { maxLength: 20 })
      .execute(() => ({ success: true }));
    expect(textSelectionOf(action).multiline).toBeUndefined();
  });

  it('reaches the pick metadata a host serializes', () => {
    const { game, player } = fixture();
    const action = Action.create<any>('setDescription')
      .enterText('description', {
        prompt: 'Empire description',
        minLength: 10,
        maxLength: 1000,
        multiline: true,
      })
      .execute(() => ({ success: true }));
    const pick = buildPickMetadata(game as any, player as any, 'setDescription', textSelectionOf(action));
    expect(pick).toMatchObject({
      name: 'description',
      type: 'text',
      prompt: 'Empire description',
      minLength: 10,
      maxLength: 1000,
      multiline: true,
    });
    expect(JSON.parse(JSON.stringify(pick)).multiline).toBe(true);
  });

  it('omits it from the pick metadata of a single-line field', () => {
    const { game, player } = fixture();
    const action = Action.create<any>('setNickname')
      .enterText('nickname', { maxLength: 20 })
      .execute(() => ({ success: true }));
    const pick = buildPickMetadata(game as any, player as any, 'setNickname', textSelectionOf(action));
    expect('multiline' in pick).toBe(false);
  });

  it('changes no rule: the same length bounds still apply', () => {
    const action = Action.create<any>('setDescription')
      .enterText('description', { minLength: 5, maxLength: 12, multiline: true })
      .execute(() => ({ success: true }));
    const selection = textSelectionOf(action);
    const { game, player } = fixture();
    const executor = game.getActionExecutor();

    const short = executor.validateSelection(selection, 'four', player as any, {});
    expect(short.valid).toBe(false);
    expect(short.errors.join(' ')).toContain('at least 5 characters');

    const long = executor.validateSelection(selection, 'far too long to fit', player as any, {});
    expect(long.valid).toBe(false);
    expect(long.errors.join(' ')).toContain('at most 12 characters');
  });

  it('admits line breaks, which is the whole reason the option exists', () => {
    const action = Action.create<any>('setDescription')
      .enterText('description', { minLength: 1, maxLength: 100, multiline: true })
      .execute(() => ({ success: true }));
    const { game, player } = fixture();
    const value = 'First line.\nSecond line.\n\nFourth line.';
    const result = game
      .getActionExecutor()
      .validateSelection(textSelectionOf(action), value, player as any, {});
    expect(result.valid).toBe(true);
    expect(value).toHaveLength(38);
  });
});
