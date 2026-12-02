import { describe, it, expectTypeOf } from 'vitest';
// Type imports are erased; these link the test to the files for verify's related-tests check.
import './types.js';
import './index.js';

describe('boardsmith/client state types', () => {
  it('is named only PlayerGameState: boardsmith/client has no PlayerState alias (#1748)', () => {
    // @ts-expect-error boardsmith/client exports no PlayerState.
    expectTypeOf<import('./index.js').PlayerState>().toBeObject();
  });
});
