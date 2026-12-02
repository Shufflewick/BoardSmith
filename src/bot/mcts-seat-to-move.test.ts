import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  simultaneousActionStep,
  type GameOptions,
} from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import type { MCTSNode } from './types.js';

class RaidGame extends Game<RaidGame, Player> {
  scouted: number[] = [];
  looted: Array<{ seat: number; where: string }> = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<RaidGame>('scout')
        .condition({ 'has not scouted': (ctx) => !(ctx.game as RaidGame).scouted.includes(ctx.player.seat) })
        .chooseFrom('route', { choices: ['ridge', 'river'] })
        .execute((_a, ctx) => {
          (ctx.game as RaidGame).scouted.push(ctx.player.seat);
          return { success: true, followUp: { action: 'loot', args: { by: ctx.player.seat } } };
        }),
      Action.create<RaidGame>('loot')
        .condition({ 'only as a follow-up': () => false })
        .chooseFrom('where', { choices: ['north', 'south'] })
        .execute((args, ctx) => {
          const by = (args as Record<string, unknown>).by;
          if (by !== ctx.player.seat) throw new Error(`loot carried by ${String(by)}`);
          (ctx.game as RaidGame).looted.push({ seat: ctx.player.seat, where: args.where as string });
        }),
    );
    this.setFlow({
      root: simultaneousActionStep({
        actions: ['scout'],
        playerDone: (ctx, player) => (ctx.game as RaidGame).scouted.includes(player.seat),
      }),
    });
  }

  override isFinished(): boolean {
    return super.isFinished() || this.looted.length === 3;
  }

  override getWinners(): Player[] {
    if (!this.isFinished()) return [];
    return this.looted.filter((l) => l.where === 'north').map((l) => this.getPlayer(l.seat)!);
  }
}

type SearchInternals = {
  runSearch(): Promise<{ root: MCTSNode }>;
  captureSnapshot(): unknown;
  restoreGame(snapshot: unknown): RaidGame;
  rootSnapshot: unknown;
  searchGame: RaidGame | null;
  applyMoveToSearchGame(node: MCTSNode): 'made' | 'refused' | 'refusedAfterChanges';
};

function botFor(game: RaidGame, seat: number): SearchInternals {
  return new MCTSBot(game, RaidGame, 'raid', seat, {
    iterations: 200,
    playoutDepth: 6,
    seed: `raid-${seat}`,
    timeout: Infinity,
    async: false,
  }) as unknown as SearchInternals;
}

function newRaid(): RaidGame {
  const game = new RaidGame({ playerCount: 3, playerNames: ['A', 'B', 'C'], seed: 'raid' });
  game.startFlow();
  return game;
}

function everyNode(root: MCTSNode): MCTSNode[] {
  const out: MCTSNode[] = [];
  const walk = (node: MCTSNode) => {
    out.push(node);
    node.children.forEach(walk);
  };
  walk(root);
  return out;
}

describe('MCTSBot: one seat per search node (#522)', () => {
  it('makes every root move for the bot\'s own seat, not the first awaiting seat', async () => {
    const game = newRaid();
    const bot = botFor(game, 3);

    const { root } = await bot.runSearch();
    expect(root.currentPlayer).toBe(3);
    expect(root.children.length).toBe(2);

    for (const child of root.children) {
      bot.rootSnapshot = bot.captureSnapshot();
      bot.searchGame = bot.restoreGame(bot.rootSnapshot);
      expect(bot.applyMoveToSearchGame(child)).toBe('made');
      expect(bot.searchGame.scouted).toEqual([3]);
    }
  });

  it('lists and makes a held follow-up for the seat that holds it', async () => {
    const game = newRaid();
    game.continueFlow('scout', { route: 'ridge' }, 1);
    expect(game.getFlowState()!.awaitingPlayers!.find((p) => p.playerIndex === 1))
      .toMatchObject({ completed: false, availableActions: [] });

    const bot = botFor(game, 2);
    const { root } = await bot.runSearch();
    const nodes = everyNode(root);

    for (const node of nodes) expect([...node.refusedMoveKeys]).toEqual([]);

    const lootMoves = nodes.flatMap((node) =>
      node.children.filter((child) => child.parentMove!.action === 'loot').map((child) => child.parentMove!.args),
    );
    expect(lootMoves.length).toBeGreaterThan(0);
    for (const args of lootMoves) expect(Object.keys(args)).toEqual(['where']);
  });
});

class GatedPickGame extends Game<GatedPickGame, Player> {
  picked: number[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<GatedPickGame>('pick')
        .chooseFrom('card', { choices: ['ace', 'king', 'queen'] })
        .execute((_a, ctx) => {
          (ctx.game as GatedPickGame).picked.push(ctx.player.seat);
        }),
    );
    this.setFlow({
      root: simultaneousActionStep({
        actions: ['pick'],
        playerDone: (ctx, player) => (ctx.game as GatedPickGame).picked.includes(player.seat),
        allDone: () => false,
      }),
    });
  }
}

describe('MCTSBot: a step held open after every seat is done', () => {
  function gatedBot(seat: number) {
    const game = new GatedPickGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'gated' });
    game.startFlow();
    const bot = new MCTSBot(game, GatedPickGame, 'gated', seat, {
      iterations: 100,
      playoutDepth: 6,
      seed: `gated-${seat}`,
      timeout: Infinity,
      async: false,
    });
    return { game, bot };
  }

  it('plays its own move, scoring the stalled position as a leaf', async () => {
    const { bot } = gatedBot(1);
    const move = await bot.play();
    expect(move?.action).toBe('pick');
  });

  it('gives the stalled node no moves and the bot\'s seat, as for a finished game', async () => {
    const { bot } = gatedBot(1);
    const { root } = await (bot as unknown as { runSearch(): Promise<{ root: MCTSNode }> }).runSearch();
    const stalled = everyNode(root).filter((node) => node.parent !== null && node.parent.parent !== null);
    expect(stalled.length).toBeGreaterThan(0);
    for (const node of stalled) {
      expect(node.flowState.complete).toBeFalsy();
      expect(node.allMoves).toEqual([]);
      expect(node.currentPlayer).toBe(1);
    }
  });
});

class SitOutGame extends Game<SitOutGame, Player> {
  picked: number[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create<SitOutGame>('pick')
        .disabled((ctx) => (ctx.player.seat === 1 ? 'Seat 1 sits this round out.' : false))
        .chooseFrom('card', { choices: ['ace', 'king', 'queen'] })
        .execute((_a, ctx) => {
          (ctx.game as SitOutGame).picked.push(ctx.player.seat);
        }),
    );
    this.setFlow({
      root: simultaneousActionStep({
        actions: ['pick'],
        playerDone: (ctx, player) => (ctx.game as SitOutGame).picked.includes(player.seat),
      }),
    });
  }

  override isFinished(): boolean {
    return super.isFinished() || this.picked.length === 2;
  }
}

describe('MCTSBot: a due seat with only disabled actions (#1133)', () => {
  it('searches the next due seat that has an enabled move', async () => {
    const game = new SitOutGame({ playerCount: 3, playerNames: ['A', 'B', 'C'], seed: 'sit-out' });
    game.startFlow();
    expect(game.getFlowState()!.awaitingPlayers!.find((p) => p.playerIndex === 1))
      .toMatchObject({ completed: false, availableActions: ['pick'] });

    const bot = new MCTSBot(game, SitOutGame, 'sit-out', 3, {
      iterations: 50,
      playoutDepth: 6,
      seed: 'sit-out-3',
      timeout: Infinity,
      async: false,
    });
    const { root } = await (bot as unknown as { runSearch(): Promise<{ root: MCTSNode }> }).runSearch();

    expect(root.children.length).toBe(3);
    for (const child of root.children) {
      expect(child.currentPlayer).toBe(2);
      expect(child.allMoves.map((m) => m.args.card)).toEqual(['ace', 'king', 'queen']);
      expect(child.children.length).toBeGreaterThan(0);
    }
  });
});
