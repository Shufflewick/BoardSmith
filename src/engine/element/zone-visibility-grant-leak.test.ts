import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  type GameOptions,
} from '../index.js';
import { GameRunner } from '../../runtime/index.js';

class Card extends Piece<GrantLeakGame> {
  suit!: string;
}

class SecretZone extends Space<GrantLeakGame> {}

class GrantLeakGame extends Game<GrantLeakGame, Player> {
  secretZone!: SecretZone;

  constructor(options: GameOptions) {
    super(options);

    this.secretZone = this.create(SecretZone, 'secret-zone');
    this.secretZone.contentsHidden();
    this.secretZone.createMany(3, Card, 'card', (i) => ({ suit: ['H', 'S', 'D'][i] }));

    this.registerAction(Action.create('noop').execute(() => ({ success: true })));
    this.registerAction(
      Action.create('grantSeat2').execute((_args, ctx) => {
        (ctx.game as GrantLeakGame).secretZone.addZoneVisibleTo(2);
        return { success: true };
      })
    );

    this.setFlow(
      {
        root: actionStep({
          actions: ['noop', 'grantSeat2'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
          maxMoves: 10,
        }),
      }
    );
  }
}

function buildRunner(): GameRunner<GrantLeakGame> {
  const runner = new GameRunner<GrantLeakGame>({
    GameClass: GrantLeakGame,
    gameType: 'grant-leak-test',
    gameOptions: { playerCount: 3, seed: 'grant-leak-seed' },
  });
  runner.start();
  return runner;
}

function zoneFrame(runner: GameRunner<GrantLeakGame>, seat: number) {
  const view = runner.game.toJSONForPlayer(seat);
  return view.children?.find((c) => c.name === 'secret-zone');
}

describe('F-09 residual: hidden-zone grant roster does not leak in per-player frames', () => {
  it("a non-granted seat's frame does not disclose that another seat holds a grant", () => {
    const runner = buildRunner();
    expect(runner.performAction('grantSeat2', 1, {}).success).toBe(true);
    expect(runner.game.secretZone.getZoneVisibility()?.addPlayers).toEqual([2]);

    const seat3Zone = zoneFrame(runner, 3);
    expect(seat3Zone).toBeDefined();
    expect(seat3Zone?.zoneVisibility?.addPlayers ?? []).not.toContain(2);
  });

  it("a granted seat's own frame may still learn it is granted (self-only)", () => {
    const runner = buildRunner();
    expect(runner.performAction('grantSeat2', 1, {}).success).toBe(true);

    const seat2Zone = zoneFrame(runner, 2);
    expect(seat2Zone?.zoneVisibility?.addPlayers ?? []).not.toContain(1);
    expect(seat2Zone?.zoneVisibility?.addPlayers ?? []).not.toContain(3);
  });

  it('the full toJSON() (checkpoint/restore path) keeps the complete grant roster and a granted seat still sees contents after restore', () => {
    const runner = buildRunner();
    expect(runner.performAction('grantSeat2', 1, {}).success).toBe(true);

    const full = runner.game.toJSON();
    const zoneJson = full.children?.find((c) => c.name === 'secret-zone');
    expect(zoneJson?.zoneVisibility?.addPlayers).toEqual([2]);

    const snapshot = JSON.parse(JSON.stringify(runner.getSnapshot()));
    const restored = GameRunner.fromSnapshot<GrantLeakGame>(snapshot, GrantLeakGame);
    const seat2Zone = restored.game
      .toJSONForPlayer(2)
      .children?.find((c) => c.name === 'secret-zone');
    expect(seat2Zone?.children?.length).toBe(3);
  });
});
