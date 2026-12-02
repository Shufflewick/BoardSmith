import { describe, it, expect } from 'vitest';
import { Game, Space, Player, Action, FlowEngine, eachPlayer, simultaneousActionStep, execute,  } from '../index.js';

class Ghost extends Player {}

class RosterGame extends Game<RosterGame, Player> {}

describe('turn order comes from the roster, not from an instanceof search', () => {
  it('gives eachPlayer one iteration per seat, ignoring off-roster Player elements (guard)', () => {
    const game = new RosterGame({ playerCount: 2 });
    const board = game.create(Space, 'board');
    board.create(Ghost, 'ghost');

    expect(game.players).toHaveLength(2);
    expect([...game.all(Player)]).toHaveLength(3);

    const acted: number[] = [];
    const engine = new FlowEngine(
      game,
      {
        root: eachPlayer({
          do: execute((ctx) => {
            acted.push(ctx.player!.seat);
          }),
        }),
      }
    );
    engine.start();

    expect(acted).toEqual([1, 2]);
  });

  it('opens a simultaneous step to the seats only', () => {
    const game = new RosterGame({ playerCount: 2 });
    const board = game.create(Space, 'board');
    board.create(Ghost, 'ghost');

    game.registerActions(Action.create<RosterGame>('wait').execute(() => {}));

    const engine = new FlowEngine(
      game,
      {
        root: simultaneousActionStep({ actions: ['wait'] }),
      }
    );
    const state = engine.start();

    expect(state.awaitingPlayers?.map((p) => p.playerIndex)).toEqual([1, 2]);
  });
});
