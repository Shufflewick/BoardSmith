import { describe, it, expect } from 'vitest';
import type { UseActionControllerReturn } from './useActionControllerTypes.js';
import type { BoardBaseProps } from '../board-props.js';
import type { PlayContext } from './useGameContext.js';
// Type imports are erased; this links the test to the file for verify's related-tests check.
import './useActionControllerTypes.js';

describe('the controller a board is handed (#1641)', () => {
  it('has no execute, so a board starts a verb with start and the panel shows it', () => {
    const fromProps = {} as BoardBaseProps['actionController'];
    const fromContext = {} as PlayContext['actionController'];
    // @ts-expect-error A board takes an action only through start, which the panel follows.
    expect(fromProps.execute).toBeUndefined();
    // @ts-expect-error The same controller, injected by a component under the board.
    expect(fromContext.execute).toBeUndefined();
  });
});
