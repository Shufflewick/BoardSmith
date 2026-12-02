import { describe, it, expect, vi } from 'vitest';
import { _clearShownWarnings } from '../../utils/dev.js';
import { Game, Player, Piece, Space, Action, actionStep, type GameOptions } from '../index.js';
import { GameRunner } from '../../runtime/index.js';

class Coin extends Piece<StaleRefGame> {}

class StaleRefGame extends Game<StaleRefGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    // The mistake under test: a constructor local captured by an action closure.
    const stash = this.create(Space, 'stash');
    this.create(Coin, 'coin');

    this.registerAction(
      Action.create('hoard').execute((_args, ctx) => {
        ctx.game.first(Coin)?.putInto(stash);
        return { success: true };
      }),
    );

    this.setFlow({
      root: actionStep({
        actions: ['hoard'],
        player: (ctx) => ctx.game.getPlayer(1)!,
        repeatUntil: () => false,
        maxMoves: 10,
      }),
    });
  }
}

function startRunner(): GameRunner<StaleRefGame> {
  const runner = new GameRunner<StaleRefGame>({
    GameClass: StaleRefGame,
    gameType: 'stale-ref-test',
    gameOptions: { playerCount: 1, seed: 'stale-ref-seed' },
  });
  runner.start();
  return runner;
}

function hoardWarnings(runner: GameRunner<StaleRefGame>): string[] {
  _clearShownWarnings();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(runner.performAction('hoard', 1, {}).success).toBe(true);
  const messages = warn.mock.calls.map((call) => String(call[0]));
  warn.mockRestore();
  return messages.filter((message) => message.includes('detached'));
}

describe('a move into an element captured before a restore', () => {
  it('does not warn on the live game, where the captured local is still attached', () => {
    expect(hoardWarnings(startRunner())).toEqual([]);
  });

  it('warns in development mode once a restore has discarded the tree the closure captured', () => {
    const snapshot = JSON.parse(JSON.stringify(startRunner().getSnapshot()));
    const restored = GameRunner.fromSnapshot<StaleRefGame>(snapshot, StaleRefGame);

    const warnings = hoardWarnings(restored);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/closure built in the game constructor/);
  });
});
