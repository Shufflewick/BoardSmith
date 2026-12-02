// Use these, not a hand-built hidden element: the engine puts the marker in attributes.__hidden (#491).
import {
  Game,
  Player,
  Space,
  Card,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
  type ElementJSON,
} from '../../../engine/index.js';
import { createTestGame } from '../../../testing/test-game.js';

class SecretCard extends Card<HiddenHandGame> {
  rank!: string;
}

class HiddenHandGame extends Game<HiddenHandGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([SecretCard]);
    for (const player of this.all(Player)) {
      const hand = this.create(Space, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      hand.create(SecretCard, `card-${player.seat}`, { rank: player.seat === 1 ? 'A' : 'K' });
    }
    this.registerAction(Action.create<HiddenHandGame>('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function handCardInViewOf(viewerSeat: number, handOwnerSeat: number): ElementJSON {
  const game = createTestGame(HiddenHandGame, { playerCount: 2, seed: 'presentation-hidden' });
  const root = game.getPlayerView(viewerSeat).state;
  const hand = root.children?.find((c) => c.name === `hand-${handOwnerSeat}`);
  const card = hand?.children?.[0];
  if (!card) throw new Error(`seat ${viewerSeat}'s view has no card in hand-${handOwnerSeat}`);
  return card;
}

export function hiddenOpponentCard(): ElementJSON {
  return handCardInViewOf(1, 2);
}

export function ownCardOfSeat1(): ElementJSON {
  return handCardInViewOf(1, 1);
}

