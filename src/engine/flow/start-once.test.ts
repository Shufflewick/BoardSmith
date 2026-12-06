import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, eachPlayer, loop, sequence, execute, type GameOptions } from '../index.js';
import { createTestGame } from '../../testing/test-game.js';

class OpeningGame extends Game<OpeningGame, Player> {
  setups = 0;
  openings = 0;
  turns = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      setup: (ctx) => {
        ctx.game.setups++;
      },
      root: sequence(
        execute((ctx) => {
          ctx.game.openings++;
        }),
        loop({
          maxIterations: 20,
          do: eachPlayer({
            do: sequence(
              actionStep({ actions: ['pass'] }),
              execute((ctx) => {
                ctx.game.turns++;
              }),
            ),
          }),
        }),
      ),
    });
  }
}

const ALREADY_STARTED = /This game has already started/;

describe('starting a game once (#502)', () => {
  it('refuses a second start on a game createTestGame already started', () => {
    const tg = createTestGame(OpeningGame, { playerCount: 2, seed: 'once' });
    expect(() => tg.start()).toThrow(ALREADY_STARTED);
    expect(() => tg.start()).toThrow(/remove the extra \.start\(\) call, or pass autoStart: false/);
  });

  it('runs the opening once, and a refused second start runs nothing', () => {
    const tg = createTestGame(OpeningGame, { playerCount: 2, seed: 'once' });
    expect(tg.game.setups).toBe(1);
    expect(tg.game.openings).toBe(1);

    expect(() => tg.game.startFlow()).toThrow(ALREADY_STARTED);
    expect(tg.game.setups).toBe(1);
    expect(tg.game.openings).toBe(1);
  });

  it('starts a game created with autoStart: false exactly once', () => {
    const tg = createTestGame(OpeningGame, { playerCount: 2, seed: 'once', autoStart: false });
    expect(tg.game.openings).toBe(0);
    tg.start();
    expect(tg.game.openings).toBe(1);
    expect(() => tg.start()).toThrow(ALREADY_STARTED);
  });
});
