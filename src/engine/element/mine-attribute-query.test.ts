import { describe, it, expect } from 'vitest';
import { Game, Player, Piece, Space, Action, loop, eachPlayer, actionStep, type GameOptions } from '../index.js';
import { createTestGame } from '../../testing/index.js';

class Tile extends Piece<SweeperGame> {
  mine = false;
}

class SweeperGame extends Game<SweeperGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Tile]);
    const field = this.create(Space, 'field');
    for (const [name, mine] of [['a', true], ['b', false], ['c', true]] as const) field.create(Tile, name, { mine });
    this.registerAction(
      Action.create<SweeperGame>('defuse')
        .chooseElement('tile', { elements: (ctx) => [...ctx.game.all(Tile, { mine: true })] })
        .execute(({ tile }) => {
          (tile as Tile).mine = false;
        }),
    );
    this.setFlow({ root: loop({ unbounded: true, do: eachPlayer({ do: actionStep({ actions: ['defuse'] }) }) }) });
  }
}

describe('an element query on a game attribute named mine', () => {
  it('offers exactly the tiles whose mine attribute is true', () => {
    const testGame = createTestGame(SweeperGame, { playerCount: 2, autoStart: false });

    const choices = testGame.game.getSelectionChoices('defuse', 'tile', testGame.getPlayer(1));

    expect(choices.map((choice) => (choice.value as Tile).name).sort()).toEqual(['a', 'c']);
  });
});
