import { describe, it, expect } from 'vitest';
import {
  Game,
  Space,
  Piece,
  Player,
  Action,
  forEach,
  sequence,
  actionStep,
  execute,
  type FlowContext,
} from '../engine/index.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';
import { GameRunner } from './runner.js';

class Token extends Piece<RelinkGame> {
  marked = false;
}
class Bag extends Space<RelinkGame> {}

class RelinkGame extends Game<RelinkGame, Player> {
  bag!: Bag;

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerElements([Token, Bag]);

    this.bag = this.create(Bag, 'bag');
    this.bag.create(Token, 'token-a');
    this.bag.create(Token, 'token-b');

    this.registerActions(Action.create('mark').execute(() => ({ success: true })));

    this.setFlow({
      root: forEach<Token>({
        collection: (ctx: FlowContext) => (ctx.game as RelinkGame).bag.all(Token),
        as: 'token',
        do: sequence(
          actionStep({ actions: ['mark'], turnScope: 'restart' }),
          execute((ctx: FlowContext) => {
            const token = ctx.get<Token>('token');
            if (token) {
              token.marked = true;
            }
          }),
        ),
      }),
    });
  }
}

describe('fromSnapshot flow-variable re-linking', () => {
  it('re-links an element-valued forEach variable to the loaded tree across a snapshot JSON round-trip', () => {
    const runner = new GameRunner({
      GameClass: RelinkGame,
      gameType: 'relink',
      gameOptions: { playerCount: 1, playerNames: ['Solo'], seed: 'relink' },
    });
    runner.start();

    const firstTokenId = runner.game.bag.all(Token)[0].id;
    expect(runner.game.getFlowState()?.position.variables.token).toBeDefined();

    // Cross the JSON boundary as the executor does, so the element in the flow variable is detached.
    const snapshot = JSON.parse(JSON.stringify(runner.getSnapshot())) as GameStateSnapshot;
    const restored = GameRunner.fromSnapshot(snapshot, RelinkGame);

    const result = restored.performAction('mark', 1, {});
    expect(result.success).toBe(true);

    const restoredFirstToken = restored.game.getElementById(firstTokenId) as Token;
    expect(restoredFirstToken.marked).toBe(true);
  });
});
