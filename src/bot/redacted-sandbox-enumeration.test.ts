import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  simultaneousActionStep,
  enumerateLegalMoves,
  RedactedAttributeError,
  type GameOptions,
} from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';

class Scout extends Player<TravelGame, Scout> {
  static override visibleAttributes: string[] = [];
  loc = 0;
  pack: string[] = [];
}

function stepsFrom(loc: number): number[] {
  if (loc <= 0) {
    throw new Error(`stepsFrom(${loc}): sector ${loc} is not a place any scout can legally stand.`);
  }
  return [loc - 1, loc + 1];
}

class TravelGame extends Game<TravelGame, Scout> {
  static override PlayerClass = Scout;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('travel')
        .condition({
          'scout has a position': (ctx) => (ctx.player as Scout).loc > 0,
        })
        .chooseFrom('to', {
          prompt: 'Where to?',
          choices: (ctx) => stepsFrom((ctx.player as Scout).loc),
        })
        .execute((args, ctx) => {
          (ctx.player as Scout).loc = args.to as number;
          return { success: true };
        })
    );

    this.registerAction(
      Action.create('trade')
        .chooseFrom('item', {
          prompt: 'Trade what?',
          choices: (ctx) => (ctx.player as Scout).pack,
        })
        .execute(() => ({ success: true }))
    );

    this.registerAction(
      Action.create('camp')
        .validate((_args, ctx) => ((ctx.player as Scout).loc === 1 ? 'You are already home.' : true))
        .execute(() => ({ success: true }))
    );

    this.registerAction(
      Action.create('pass')
        .execute(() => ({ success: true }))
    );

    this.setFlow({
      root: simultaneousActionStep({
        actions: ['travel', 'trade', 'camp', 'pass'],
        playerDone: () => false,
      }),
    });
  }
}

function createTravelGame(seed: string): TravelGame {
  const game = new TravelGame({ playerCount: 2, playerNames: ['Bot', 'Rival'], seed });
  game.getPlayer(1)!.loc = 11;
  game.getPlayer(1)!.pack = ['rope'];
  game.getPlayer(2)!.loc = 22;
  game.getPlayer(2)!.pack = ['flint'];
  game.startFlow();
  return game;
}

function sandboxFor(game: TravelGame, seat: number): TravelGame {
  const bot = new MCTSBot(
    game,
    TravelGame,
    'travel',
    seat,
    { iterations: 20, playoutDepth: 0, seed: 'sandbox', async: false, usePNS: false },
    { objectives: () => ({ nothing: { weight: 1, checker: () => 0 } }) },
  );
  return (bot as any).restoreGame((bot as any).captureSnapshot()) as TravelGame;
}

describe('#19: enumerating another seat\'s moves inside a redacted search sandbox', () => {
  it('the sandbox knows it does not know where the rival stands', () => {
    const sandbox = sandboxFor(createTravelGame('s1'), 1);

    expect(sandbox.getPlayer(2)!.isAttributeRedacted('loc')).toBe(true);
    expect(() => sandbox.getPlayer(2)!.loc).toThrow(RedactedAttributeError);
    expect(sandbox.getPlayer(1)!.loc).toBe(11);
  });

  it('enumerates no move for an action whose gates cannot be answered without the withheld value', () => {
    const sandbox = sandboxFor(createTravelGame('s2'), 1);

    const moves = enumerateLegalMoves(sandbox, 2);

    expect(moves.map((m) => m.action)).toEqual(['pass']);
  });

  it('still enumerates the bot\'s own moves in full', () => {
    const sandbox = sandboxFor(createTravelGame('s3'), 1);

    const moves = enumerateLegalMoves(sandbox, 1);
    const byAction = new Set(moves.map((m) => m.action));

    expect(byAction).toEqual(new Set(['travel', 'trade', 'camp', 'pass']));
    expect(moves.filter((m) => m.action === 'travel').map((m) => m.args.to).sort()).toEqual([10, 12]);
  });

  it('enumerates every action once the rival\'s position becomes known in the sandbox', () => {
    const sandbox = sandboxFor(createTravelGame('s4'), 1);
    sandbox.getPlayer(2)!.loc = 5;
    sandbox.getPlayer(2)!.pack = ['flint'];

    const byAction = new Set(enumerateLegalMoves(sandbox, 2).map((m) => m.action));

    expect(byAction).toEqual(new Set(['travel', 'trade', 'camp', 'pass']));
  });

  it('the bot\'s own enumeration reads the same gates enumerateLegalMoves does', () => {
    const game = createTravelGame('s6');
    game.getPlayer(1)!.loc = 1; // `camp` refuses a scout who is already home
    const bot = new MCTSBot(
      game,
      TravelGame,
      'travel',
      1,
      { iterations: 10, playoutDepth: 0, seed: 's6', async: false, usePNS: false },
      { objectives: () => ({ nothing: { weight: 1, checker: () => 0 } }) },
    );

    const moves = (bot as any).movesFor(game, game.getFlowState()!, 1, { sample: false }).moves as Array<{ action: string }>;

    expect(moves.map((m) => m.action)).not.toContain('camp');
    expect(moves.map((m) => m.action)).toContain('travel');
  });

  it('runs a full search over a simultaneous step without the game writing redaction-aware code', async () => {
    const game = createTravelGame('s5');
    const bot = new MCTSBot(
      game,
      TravelGame,
      'travel',
      1,
      { iterations: 30, playoutDepth: 2, seed: 's5', async: false, usePNS: false },
      { objectives: () => ({ home: { weight: 1, checker: (g) => ((g as TravelGame).getPlayer(1)!.loc > 10 ? 1 : 0) } }) },
    );

    const move = await bot.play();

    expect(move).not.toBeNull();
    expect(['travel', 'trade', 'camp', 'pass']).toContain(move!.action);
  });
});
