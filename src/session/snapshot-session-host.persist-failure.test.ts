/**
 * A failing `persist` adapter never stops play (ERR-03, T-126-04).
 *
 * A storage failure is the platform's problem to report, not the game's: the
 * move it failed to save has already happened, the table carries on, and the
 * failure is logged as a persistence failure and nothing else. In particular a
 * save that fails while a bot is moving is not a bot failure.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { Game, Player, Action, actionStep, type GameOptions } from '../engine/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { SnapshotSessionHost, type SnapshotSessionAdapters } from './snapshot-session-host.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Seat 2 is to move first and once; a bot plays it. */
class BotActsFirstGame extends Game<BotActsFirstGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('move').execute(() => ({ success: true })));
    this.setFlow({
      root: actionStep({ actions: ['move'], player: (ctx) => ctx.game.getPlayer(2)! }),
    });
  }
}

function hostFor(def: GameDefinitionLike, extra: Partial<SnapshotSessionAdapters>) {
  const gameOptions = { playerCount: 2, seed: 'persist-failure' };
  return new SnapshotSessionHost({
    playerCount: 2,
    executeOp: (snap, pend, op) => executeOp(def, gameOptions, snap, pend, op),
    record: () => {},
    push: () => {},
    ...extra,
  });
}

describe('a failing persist adapter never stops play', () => {
  it('a save that fails during a bot turn is logged as a persistence failure, the bot move still lands, and no bot failure is logged', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = hostFor(
      { gameClass: BotActsFirstGame, gameType: 'bot-acts-first', minPlayers: 2, maxPlayers: 2 },
      {
        persist: async () => {
          throw new Error('disk full');
        },
      },
    );
    host.setBotSeats([{ seat: 2, level: 'easy' }]);
    await host.start();

    await host.runBotTurns();

    expect(host.isComplete).toBe(true);
    // Every console error is the persistence report, never a bot giving up.
    const logged = consoleError.mock.calls.map((c) => String(c[0]));
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.every((m) => m.includes('persist failed: disk full'))).toBe(true);
  });
});
