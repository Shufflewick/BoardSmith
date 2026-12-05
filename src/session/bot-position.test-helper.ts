import { Game, Player, Space, Card, Action, loop, eachPlayer, sequence, setVar, actionStep, type GameOptions, type FlowContext } from '../engine/index.js';
import type { BotStrategy } from '../bot/index.js';
import type { GameDefinitionLike } from './stateless-ops.js';

export class ValueCard extends Card<HandsGame> {
  value!: number;
}

class Scorer extends Player<HandsGame> {
  score = 0;
}

// Each seat holds a hidden hand and plays one card a turn; the flow names a card the seat to move cannot see.
export class HandsGame extends Game<HandsGame, Scorer> {
  static override PlayerClass = Scorer;
  deck!: Space<HandsGame>;
  discard!: Space<HandsGame>;

  handOf(seat: number): Space<HandsGame> {
    return this.first(Space<HandsGame>, `hand-${seat}`)!;
  }

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([ValueCard, Space]);
    this.deck = this.create(Space<HandsGame>, 'deck');
    this.deck.contentsHidden();
    for (let value = 1; value <= 12; value++) this.deck.create(ValueCard, `card-${value}`, { value });
    this.deck.shuffle();
    this.discard = this.create(Space<HandsGame>, 'discard');
    for (const player of this.players) {
      const hand = this.create(Space<HandsGame>, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      for (let i = 0; i < 3; i++) this.deck.first(ValueCard)!.putInto(hand);
    }

    this.registerAction(
      Action.create<HandsGame>('play')
        .chooseElement('card', { elements: (ctx) => [...ctx.game.handOf(ctx.player.seat).all(ValueCard)] })
        .execute((args, ctx) => {
          const card = args.card as ValueCard;
          (ctx.player as Scorer).score += card.value;
          ctx.game.animate('played', { seat: ctx.player.seat });
          card.putInto(ctx.game.discard);
          ctx.game.deck.first(ValueCard)?.putInto(ctx.game.handOf(ctx.player.seat));
          return { success: true };
        }),
    );

    this.setFlow({
      root: loop({
        maxIterations: 3,
        do: eachPlayer({
          do: sequence(
            setVar('rivalCard', (ctx: FlowContext<HandsGame>) => ctx.game.handOf(ctx.game.players.length + 1 - ctx.player!.seat).first(ValueCard)),
            actionStep({ actions: ['play'] }),
          ),
        }),
      }),
    });
  }
}

// Reads every card's value on restore without asking whether the seat was told it, so a seat's copy cannot be built.
export class PeekingHandsGame extends HandsGame {
  protected override afterRestore(): void {
    for (const card of this.all(ValueCard)) void card.value;
  }
}

const strategy: BotStrategy = {
  levels: { easy: { iterations: 30 } },
  objectives: (_game, seat) => ({
    score: { weight: 1, checker: (game) => Math.min(1, (game as HandsGame).getPlayer(seat)!.score / 36) },
  }),
};

export const handsDefinition = {
  gameClass: HandsGame,
  gameType: 'hands',
  minPlayers: 2,
  maxPlayers: 2,
  bot: strategy,
} satisfies GameDefinitionLike;
