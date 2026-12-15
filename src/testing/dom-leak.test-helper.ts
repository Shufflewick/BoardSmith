import {
  Game,
  Player,
  Hand,
  Card,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
} from '../engine/index.js';
import { defineComponent, h, type PropType } from 'vue';
import { useBoardInteraction } from '../ui/composables/useBoardInteraction.js';
import { createTestGame, TestGame } from './test-game.js';

class SecretCard extends Card<SecretHandGame> {
  rank!: string;
}

export class SecretHandGame extends Game<SecretHandGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([SecretCard]);

    for (const player of this.all(Player)) {
      const hand = this.create(Hand, `hand-${player.seat}`);
      hand.player = player;
      hand.create(SecretCard, `${player.seat}-secret-card`, {
        rank: player.seat === 1 ? 'Ace' : 'King',
      });
    }

    this.registerAction(Action.create<SecretHandGame>('pass').execute(() => ({ success: true })));
    this.registerAction(
      Action.create<SecretHandGame>('peek')
        .chooseElement<'card', SecretCard>('card', {
          elements: (ctx) => this.all(SecretCard).filter((card) => (card.parent as Hand).player !== ctx.player),
          // Handed a card the seat cannot see, so the engine labels it instead (#1293).
          display: (card) => card.rank,
          // Its one target would be filled for the player, and renderAsSeat must find the action open.
          autoFill: false,
        })
        .execute(() => ({ success: true })),
    );
    this.registerAction(
      Action.create<SecretHandGame>('guess')
        .chooseElement<'card', SecretCard>('card', {
          elements: (ctx) => this.all(SecretCard).filter((card) => (card.parent as Hand).player === ctx.player),
          // The deliberate leak: a card the seat sees, labelled with the face of one it does not.
          display: (card) => this.all(SecretCard).find((other) => other !== card)!.rank,
          autoFill: false,
        })
        .execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass', 'peek', 'guess'] }) }),
      }),
    });
  }
}

export function makeSecretHandGame(seed: string): TestGame<SecretHandGame> {
  return createTestGame(SecretHandGame, { playerCount: 2, seed });
}

export interface ViewNode {
  id?: number;
  name?: string;
  rank?: string;
  children?: ViewNode[];
}

export function collectCards(node: ViewNode, into: ViewNode[] = []): ViewNode[] {
  if (node.rank !== undefined || (node.name?.includes('secret-card') ?? false)) into.push(node);
  for (const child of node.children ?? []) collectCards(child, into);
  return into;
}

export const TargetBoard = defineComponent({
  name: 'TargetBoard',
  props: { gameView: { type: Object as PropType<ViewNode | null>, default: null } },
  setup() {
    const interaction = useBoardInteraction();
    return () =>
      h(
        'div',
        { class: 'board' },
        interaction.validElements.map((target) =>
          h('button', { class: 'target', 'data-element-id': String(target.id), 'aria-label': target.display }),
        ),
      );
  },
});
