import { describe, it, expect, beforeEach } from 'vitest';
import { Game, Player, Action, actionStep, type GameOptions } from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';

interface TestPlayerConfig {
  name: string;
  isLeader?: boolean;
}

interface TestGameOptions extends GameOptions {
  playerConfigs?: TestPlayerConfig[];
}

let capturedPlayerConfigs: TestPlayerConfig[] | undefined;

class ConfigTestGame extends Game {
  leaderSeat: number = -1;

  constructor(options: TestGameOptions) {
    super(options);
    capturedPlayerConfigs = options.playerConfigs;

    if (options.playerConfigs) {
      const leaderConfig = options.playerConfigs.find(c => c.isLeader);
      if (leaderConfig) {
        const leaderIndex = options.playerConfigs.indexOf(leaderConfig);
        this.leaderSeat = leaderIndex + 1;
      }
    }

    this.registerAction(
      Action.create('pass')
        .execute(() => ({ success: true }))
    );

    this.setFlow({
      root: actionStep({ actions: ['pass'] }),
    });
  }
}

describe('MCTS Game Clone Constructor Options', () => {
  beforeEach(() => {
    capturedPlayerConfigs = undefined;
  });

  it('should preserve playerConfigs in MCTS game clones', () => {
    const playerConfigs: TestPlayerConfig[] = [
      { name: 'Player 1', isLeader: true },
      { name: 'Player 2', isLeader: false },
    ];

    const game = new ConfigTestGame({
      playerCount: 2,
      playerNames: ['Player 1', 'Player 2'],
      seed: 'test-seed',
      playerConfigs,
    });
    game.startFlow();

    expect(capturedPlayerConfigs).toEqual(playerConfigs);
    expect(game.leaderSeat).toBe(1);

    const bot = new MCTSBot(
      game,
      ConfigTestGame,
      'config-test',
      1,
      { iterations: 1, playoutDepth: 1 }
    );

    const snapshot = (bot as any).captureSnapshot();
    expect(snapshot.gameOptions).toBeDefined();
    expect(snapshot.gameOptions.playerConfigs).toEqual(playerConfigs);

    capturedPlayerConfigs = undefined;

    const restoredGame = (bot as any).restoreGame(snapshot) as ConfigTestGame;

    expect(capturedPlayerConfigs).toEqual(playerConfigs);
    expect(restoredGame.leaderSeat).toBe(1);
  });

  it('should preserve complex nested options in MCTS game clones', () => {
    const playerConfigs: TestPlayerConfig[] = [
      { name: 'Sheriff', isLeader: true },
      { name: 'Outlaw 1', isLeader: false },
      { name: 'Outlaw 2', isLeader: false },
      { name: 'Outlaw 3', isLeader: false },
      { name: 'Outlaw 4', isLeader: false },
    ];

    const game = new ConfigTestGame({
      playerCount: 5,
      playerNames: playerConfigs.map(c => c.name),
      seed: 'hero-seed',
      playerConfigs,
    });
    game.startFlow();

    expect(game.leaderSeat).toBe(1);
    expect(capturedPlayerConfigs).toHaveLength(5);
    expect(capturedPlayerConfigs![0].isLeader).toBe(true);
    expect(capturedPlayerConfigs![4].isLeader).toBe(false);

    const bot = new MCTSBot(
      game,
      ConfigTestGame,
      'config-test',
      5,
      { iterations: 1, playoutDepth: 1 }
    );

    capturedPlayerConfigs = undefined;

    const snapshot = (bot as any).captureSnapshot();
    const restoredGame = (bot as any).restoreGame(snapshot) as ConfigTestGame;

    expect(restoredGame.leaderSeat).toBe(1);
    expect(capturedPlayerConfigs).toHaveLength(5);
    expect(capturedPlayerConfigs![0].isLeader).toBe(true);
    expect(capturedPlayerConfigs![4].isLeader).toBe(false);
  });

  it('refuses a snapshot without gameOptions instead of building the search game from the wrong seed', () => {
    const game = new ConfigTestGame({
      playerCount: 2,
      playerNames: ['Player 1', 'Player 2'],
      seed: 'test-seed',
    });
    game.startFlow();

    const bot = new MCTSBot(game, ConfigTestGame, 'config-test', 1, { iterations: 1, playoutDepth: 1 });
    const { gameOptions: _dropped, ...withoutOptions } = (bot as any).captureSnapshot();

    expect(() => (bot as any).restoreGame(withoutOptions)).toThrow(/without gameOptions/);
  });

  it("gives the search game neither the game's seed nor its random position (#776)", () => {
    const game = new ConfigTestGame({
      playerCount: 2,
      playerNames: ['Player 1', 'Player 2'],
      seed: 'specific-seed-123',
    });
    game.startFlow();

    const bot = new MCTSBot(game, ConfigTestGame, 'config-test', 1, { iterations: 1, playoutDepth: 1, seed: 'bot' });
    const snapshot = (bot as any).captureSnapshot();
    const sandbox = (bot as any).restoreGame(snapshot) as ConfigTestGame;

    // Holding either would let the search read the real game's next draws.
    expect(snapshot.gameOptions.seed).not.toBe('specific-seed-123');
    expect(snapshot.randomState).not.toEqual(game.getRandomState());
    expect(sandbox.random()).not.toBe(game.random());
  });
});
