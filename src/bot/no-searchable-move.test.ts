import { describe, it, expect } from 'vitest';
import { Game, Space, Piece, Player, Action, actionStep, type GameOptions } from '../engine/index.js';
import { createBot } from './index.js';
import { GameRunner } from '../runtime/runner.js';

class Secret extends Piece<BlindGame, Player> {}
class Vault extends Space<BlindGame, Player> {}

class BlindGame extends Game<BlindGame, Player> {
  vault!: Vault;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Secret, Vault]);
    this.vault = this.create(Vault, 'vault');
    this.vault.createMany(3, Secret, 'secret');
    this.vault.contentsHidden();

    this.registerAction(
      Action.create('reveal')
        .prompt('Reveal')
        .chooseElement('secret', { from: (ctx) => (ctx.game as BlindGame).vault })
        .execute(() => {})
    );
    this.setFlow({ root: actionStep({ actions: ['reveal'] }) });
  }
}

function blindBot() {
  const runner = new GameRunner({
    GameClass: BlindGame,
    gameType: 'blind',
    gameOptions: { playerCount: 2, playerNames: ['A', 'B'], seed: 'blind' },
  });
  runner.start();
  return createBot(runner.game, BlindGame, 'blind', 1, 'easy');
}

describe('a bot whose own information state offers no move', () => {
  it('resolves to null instead of throwing', async () => {
    await expect(blindBot().play()).resolves.toBeNull();
  });

  it('says why, so the host can report the stall rather than guess at it', async () => {
    const bot = blindBot();
    await bot.play();
    expect(bot.lastStallReason).toMatch(/information state|no move/i);
  });

  it('does the same through playWithStats, with an empty stats array', async () => {
    const result = await blindBot().playWithStats();
    expect(result.move).toBeNull();
    expect(result.stats).toEqual([]);
  });
});

describe('a bot that CAN see its choices is unaffected', () => {
  class OpenGame extends Game<OpenGame, Player> {
    vault!: Vault;
    constructor(options: GameOptions) {
      super(options);
      this.registerElements([Secret, Vault]);
      this.vault = this.create(Vault, 'vault');
      this.vault.createMany(3, Secret, 'secret');
      this.registerAction(
        Action.create('reveal')
          .prompt('Reveal')
          .chooseElement('secret', { from: (ctx) => (ctx.game as OpenGame).vault })
          .execute(() => {})
      );
      this.setFlow({ root: actionStep({ actions: ['reveal'] }) });
    }
  }

  it('still returns a move', async () => {
    const runner = new GameRunner({
      GameClass: OpenGame,
      gameType: 'open',
      gameOptions: { playerCount: 2, playerNames: ['A', 'B'], seed: 'open' },
    });
    runner.start();
    const bot = createBot(runner.game, OpenGame, 'open', 1, 'easy');
    const move = await bot.play();
    expect(move).not.toBeNull();
    expect(move!.action).toBe('reveal');
    expect(bot.lastStallReason).toBeUndefined();
  });
});
