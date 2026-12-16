import { describe, it, expect, beforeEach } from 'vitest';
import { Game, Player, Action, loop, eachPlayer, actionStep, type GameOptions } from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import type { BotMove, BotStrategy } from './types.js';

let made: string[] = [];

class JunkGame extends Game<JunkGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('pick')
        .chooseFrom('option', { prompt: 'Pick', choices: ['a', 'b', 'c'] })
        .execute((args) => {
          made.push(`pick:${String(args.option)}`);
        }),
    );
    this.registerAction(
      Action.create('junk').execute(() => {
        made.push('junk');
      }),
    );
    this.setFlow({
      root: loop({ maxIterations: 20, do: eachPlayer({ do: actionStep({ actions: ['pick', 'junk'] }) }) }),
    });
  }
}

const sampler = { determinize: () => {} } satisfies BotStrategy;
const withoutJunk: BotStrategy['candidateMoves'] = (_game, _seat, listMoves) =>
  listMoves().filter((move) => move.action !== 'junk');

async function search(strategy: BotStrategy): Promise<BotMove | null> {
  const game = new JunkGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'junk' });
  game.startFlow();
  const bot = new MCTSBot(game, JunkGame, 'junk', 1, { iterations: 60, seed: 's', timeout: Infinity }, strategy);
  made = [];
  return bot.play();
}

describe('candidateMoves narrows every listing the search makes (#1387)', () => {
  beforeEach(() => {
    made = [];
  });

  it.each([
    ['without a sampler', {}],
    ['under a sampler', sampler],
  ])('a move the game leaves out is searched without the hook, %s', async (_label, strategy) => {
    await search(strategy);
    expect(made).toContain('junk');
  });

  it.each([
    ['without a sampler', {}],
    ['under a sampler', sampler],
  ])('a move the game leaves out is never made at the root, in the tree or in playouts, %s', async (_label, strategy) => {
    const move = await search({ ...strategy, candidateMoves: withoutJunk });
    expect(made.length).toBeGreaterThan(0);
    expect(made).not.toContain('junk');
    expect(move?.action).toBe('pick');
  });

  it("searches the game's own list, for every seat, without listing the rest", async () => {
    const seats = new Set<number>();
    const ownList: BotStrategy['candidateMoves'] = (_game, seat) => {
      seats.add(seat);
      return [
        { action: 'pick', args: { option: 'a' } },
        { action: 'pick', args: { option: 'b' } },
      ];
    };
    await search({ ...sampler, candidateMoves: ownList });
    expect(new Set(made)).toEqual(new Set(['pick:a', 'pick:b']));
    expect(seats).toEqual(new Set([1, 2]));
  });

  it("makes no move when the list for the bot's own seat is empty, and says the seat waits (#1537)", async () => {
    const game = new JunkGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'junk' });
    game.startFlow();
    const bot = new MCTSBot(game, JunkGame, 'junk', 1, { iterations: 60, seed: 's', timeout: Infinity }, { candidateMoves: () => [] });
    expect(await bot.play()).toBeNull();
    expect(bot.lastWait).toEqual({});
    expect(bot.lastStallReason).toMatch(/candidateMoves returned no moves for seat 1, so the seat waits until the game changes\./);
  });

  it('searches on when another seat waits below the root', async () => {
    const move = await search({ candidateMoves: (_game, seat, listMoves) => (seat === 2 ? [] : listMoves()) });
    expect(move).not.toBeNull();
  });

  it('leaves an action out of every listing without enumerating its args (#2015)', async () => {
    let wideListings = 0;
    class WideGame extends Game<WideGame, Player> {
      constructor(options: GameOptions) {
        super(options);
        this.registerAction(
          Action.create('wide')
            .chooseFrom('pick', { prompt: 'Pick', choices: ['a', 'b'] })
            .chooseFrom('then', { prompt: 'Then', choices: () => (wideListings++, ['c', 'd']) })
            .execute(() => {}),
        );
        this.registerAction(
          Action.create('step')
            .chooseFrom('option', { prompt: 'Step', choices: ['a', 'b', 'c'] })
            .execute((args) => {
              made.push(`step:${String(args.option)}`);
            }),
        );
        this.setFlow({ root: loop({ maxIterations: 20, do: eachPlayer({ do: actionStep({ actions: ['wide', 'step'] }) }) }) });
      }
    }
    const game = new WideGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'wide' });
    game.startFlow();
    const strategy: BotStrategy = { candidateMoves: (_game, _seat, listMoves) => listMoves({ except: ['wide'] }) };
    const bot = new MCTSBot(game, WideGame, 'wide', 1, { iterations: 60, seed: 's', timeout: Infinity }, strategy);
    wideListings = 0;
    expect((await bot.play())?.action).toBe('step');
    expect(made.length).toBeGreaterThan(1);
    expect(wideListings).toBe(0);
  });

  it('refuses to leave out an action the game does not have, naming it (#2015)', async () => {
    await expect(search({ candidateMoves: (_game, _seat, listMoves) => listMoves({ except: ['reEquip'] }) })).rejects.toThrow(
      /listMoves was asked to leave out "reEquip", which is not an action of this game/,
    );
  });
});
