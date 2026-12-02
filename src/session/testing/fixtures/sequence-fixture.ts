import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  simultaneousActionStep,
  sequence,
  execute,
  loop,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

class Site extends Space<SequenceGame> {}

class Hero extends Piece<SequenceGame> {}

class ExplorerPlayer extends Player<SequenceGame, ExplorerPlayer> {
  camped = false;
  recruited = false;
}

class SequenceGame extends Game<SequenceGame, ExplorerPlayer> {
  static PlayerClass = ExplorerPlayer;

  board!: Space;

  constructor(options: GameOptions) {
    super(options);

    // Hero is created mid-flow, so without registering it a restored game with a hero cannot be rebuilt.
    this.registerElements([Hero]);

    this.board = this.create(Space, 'board');
    this.board.create(Site, 'site-A');
    this.board.create(Site, 'site-B');
    this.board.create(Site, 'site-C');

    this.registerAction(
      Action.create('chooseCamp')
        .condition({
          'has not camped yet': (ctx) => !(ctx.player as ExplorerPlayer).camped,
        })
        .chooseElement('site', {
          elementClass: Site,
          filter: (el) => el.parent === this.board,
        })
        .execute((_args, ctx) => {
          (ctx.player as ExplorerPlayer).camped = true;
          return { success: true };
        }),
    );

    this.registerAction(
      Action.create('recruitFirstHero')
        .condition({
          'camped but not recruited': (ctx) => {
            const p = ctx.player as ExplorerPlayer;
            return p.camped && !p.recruited;
          },
        })
        .execute((_args, ctx) => {
          (ctx.player as ExplorerPlayer).recruited = true;
          this.create(Hero, 'hero-1');
          return { success: true };
        }),
    );

    // The awaiting step must sit in a non-last child; a last child round-trips fine and hides the restore off-by-one.
    this.setFlow({
      root: sequence(
        execute(() => {
          this.message('setup');
        }),
        loop({
          name: 'camp-setup',
          while: () => this.players.some((p) => !(p.camped && p.recruited)),
          maxIterations: 50,
          do: simultaneousActionStep({
            name: 'camp-setup-actions',
            players: () => this.players,
            actions: ['chooseCamp', 'recruitFirstHero'],
            playerDone: (_ctx, p) => (p as ExplorerPlayer).camped && (p as ExplorerPlayer).recruited,
            skipPlayer: (_ctx, p) => (p as ExplorerPlayer).camped && (p as ExplorerPlayer).recruited,
          }),
        }),
        execute(() => {
          this.message('cleanup');
        }),
      ),
    });
  }
}

export { SequenceGame, ExplorerPlayer, Site, Hero };

export const sequenceFixtureDefinition: GameDefinitionLike = {
  gameClass: SequenceGame,
  gameType: 'sequence',
  minPlayers: 1,
  maxPlayers: 4,
};
