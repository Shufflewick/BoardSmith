import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, type GameOptions } from '../engine/index.js';
import { createTestGame } from './test-game.js';

class OpenerGame extends Game<OpenerGame, Player> {
  opener = 1;
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({ root: actionStep({ actions: ['pass'], player: (ctx) => (ctx.game as OpenerGame).getPlayerOrThrow((ctx.game as OpenerGame).opener) }) });
  }
}

const gameDefinition = {
  scenarios: {
    'Second seat opens': (game: Game) => {
      (game as OpenerGame).opener = 2;
    },
  },
};

describe('createTestGame starts from a named scenario, the one the dev-host lobby lists (#1988)', () => {
  it('opens the flow on the scenario\'s board', () => {
    const game = createTestGame(OpenerGame, {
      playerCount: 2,
      scenario: { definition: gameDefinition, name: 'Second seat opens' },
    });
    expect(game.getCurrentPlayer()?.seat).toBe(2);
  });

  it('builds the board before a later start, when the test starts the game itself', () => {
    const game = createTestGame(OpenerGame, {
      playerCount: 2,
      autoStart: false,
      scenario: { definition: gameDefinition, name: 'Second seat opens' },
    });
    expect(game.game.opener).toBe(2);
    game.start();
    expect(game.getCurrentPlayer()?.seat).toBe(2);
  });

  it('throws on a name the game does not declare, naming the ones it does', () => {
    expect(() => createTestGame(OpenerGame, {
      playerCount: 2,
      scenario: { definition: gameDefinition, name: 'Second seat open' },
    })).toThrow(/"Second seat open".*"Second seat opens"/);
  });
});
