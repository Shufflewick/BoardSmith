/**
 * A seat's client state is the host's `PlayerGameState` (#1698). The client
 * once kept a drifting hand copy, `PlayerState`, then an alias of it; the alias
 * is gone (#1748) and this check, compiled by `boardsmith typecheck`, keeps it gone.
 */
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
