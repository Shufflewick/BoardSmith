import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  simultaneousActionStep,
  enumerateLegalMoves,
  type GameOptions,
} from './index.js';

class Scout extends Player {
  position = 0;
  actionPoints = 2;
}

class FieldGame extends Game<FieldGame, Scout> {
  static PlayerClass = Scout;

  constructor(options: GameOptions) {
    super(options);

    this.registerActions(
      // The choices closure throws for a scout with no position, so a skipped condition crashes.
      Action.create<FieldGame>('travel')
        .prompt('Travel')
        .condition({ 'scout has a position': (ctx) => (ctx.player as Scout).position > 0 })
        .chooseFrom('to', {
          choices: (ctx) => {
            const scout = ctx.player as Scout;
            if (scout.position <= 0) {
              throw new Error('stepsFrom(0): position 0 is not a place any scout can stand.');
            }
            return [scout.position + 1, scout.position - 1];
          },
        })
        .execute(() => {}),

      Action.create<FieldGame>('sprint')
        .prompt('Sprint')
        .chooseFrom('distance', { choices: [1, 2, 3] })
        .validate((args, ctx) =>
          (args.distance as number) <= (ctx.player as Scout).actionPoints
            ? true
            : `Sprinting ${args.distance} costs ${args.distance} action points and you have ${(ctx.player as Scout).actionPoints}.`
        )
        .execute(() => {}),

      Action.create<FieldGame>('rest').prompt('Rest').execute(() => {}),
    );

    this.setFlow(
      {
        root: simultaneousActionStep({ name: 'field', actions: ['travel', 'sprint', 'rest'] }),
      }
    );
  }
}

function started(): FieldGame {
  const game = new FieldGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'field' });
  for (const scout of game.players as Scout[]) scout.position = 5;
  game.startFlow();
  return game;
}

describe('a condition the flow state was computed before', () => {
  it('offers travel while the condition holds', () => {
    const moves = enumerateLegalMoves(started(), 1);
    expect(moves.map((m) => m.action)).toContain('travel');
  });

  it('stops offering it once the condition fails, despite the frozen list', () => {
    const game = started();
    (game.getPlayer(1) as Scout).position = 0;

    const moves = enumerateLegalMoves(game, 1);
    expect(moves.map((m) => m.action)).not.toContain('travel');
  });

  it('does not crash in the choices closure the condition was guarding', () => {
    const game = started();
    (game.getPlayer(1) as Scout).position = 0;
    expect(() => enumerateLegalMoves(game, 1)).not.toThrow();
  });

  it('still offers the actions whose conditions do hold', () => {
    const game = started();
    (game.getPlayer(1) as Scout).position = 0;
    expect(enumerateLegalMoves(game, 1).map((m) => m.action)).toContain('rest');
  });
});

describe('an action-level validate()', () => {
  it('enumerates only the submissions validate would accept', () => {
    const game = started();
    (game.getPlayer(1) as Scout).actionPoints = 2;

    const distances = enumerateLegalMoves(game, 1)
      .filter((m) => m.action === 'sprint')
      .map((m) => m.args.distance);

    expect(distances).toEqual([1, 2]);
    expect(distances).not.toContain(3);
  });

  it('drops the action entirely when validate refuses every option', () => {
    const game = started();
    (game.getPlayer(1) as Scout).actionPoints = 0;
    expect(enumerateLegalMoves(game, 1).map((m) => m.action)).not.toContain('sprint');
  });

  it('leaves an action with no validate hook alone', () => {
    expect(enumerateLegalMoves(started(), 1).map((m) => m.action)).toContain('rest');
  });
});

describe('what a bot would do with the result', () => {
  it('never enumerates a move the engine would then reject', () => {
    const game = started();
    (game.getPlayer(1) as Scout).position = 0;
    (game.getPlayer(1) as Scout).actionPoints = 1;

    const executor = game.getActionExecutor();
    const scout = game.getPlayer(1)!;
    for (const move of enumerateLegalMoves(game, 1)) {
      const actionDef = game.getAction(move.action)!;
      const validation = executor.validateAction(actionDef, scout, move.args);
      expect(validation.valid, `${move.action} ${JSON.stringify(move.args)}`).toBe(true);
    }
  });
});
