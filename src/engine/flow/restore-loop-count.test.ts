import { describe, it, expect } from 'vitest';
import { Game, Action, sequence, repeat, actionStep, type GameOptions } from '../index.js';

class ThriceGame extends Game<ThriceGame> {
  constructor(options: GameOptions) {
    super(options);
    this.registerActions(Action.create<ThriceGame>('a').execute(() => ({ success: true })));
    this.setFlow({
      root: sequence(
        repeat<ThriceGame>(3, actionStep<ThriceGame>({ name: 'again', actions: ['a'] })),
        actionStep<ThriceGame>({ name: 'after', actions: ['a'] }),
      ),
    });
  }
}

describe('a restored repeat keeps the passes it already ran', () => {
  it('leaves the repeat after the same number of passes as the live game', () => {
    const live = new ThriceGame({ playerCount: 2, seed: 's' });
    live.startFlow();
    live.continueFlow('a', {}, 1);
    live.continueFlow('a', {}, 1);

    const restored = new ThriceGame({ playerCount: 2, seed: 's' });
    restored.startFlow();
    restored.restoreFlowState(live.getFlowState()!);
    expect(restored.getFlowDebugInfo().step).toBe('again');
    restored.continueFlow('a', {}, 1);

    expect(restored.getFlowDebugInfo().step).toBe('after');
  });
});
