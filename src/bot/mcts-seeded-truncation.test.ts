import { describe, it, expect, vi, afterEach } from 'vitest';
import { Game, Action, actionStep, loop, eachPlayer, type GameOptions } from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import { DIFFICULTY_PRESETS, type BotConfig } from './types.js';

class ChoiceGame extends Game {
  constructor(options: GameOptions) {
    super(options);

    // Several choices, so the bot searches instead of short-circuiting on a single forced move.
    this.registerAction(
      Action.create('pick')
        .chooseFrom('value', { prompt: 'Pick', choices: [1, 2, 3, 4] })
        .execute(() => ({ success: true })),
    );

    this.setFlow({
      root: actionStep({ actions: ['pick'] }),
    });
  }
}

function newGame(): ChoiceGame {
  const game = new ChoiceGame({
    playerCount: 2,
    playerNames: ['Player 1', 'Player 2'],
    seed: 'game-seed',
  });
  game.startFlow();
  return game;
}

function makeBot(config: { iterations: number; seed?: string; timeout?: number }) {
  return new MCTSBot(newGame(), ChoiceGame, 'choice', 1, {
    playoutDepth: 2,
    async: false,
    ...config,
  });
}

describe('MCTS seeded-search truncation is never silent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns when a seeded search is cut short by the wall-clock timeout', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // timeout: 0 truncates at the first timeout check, so this asserts the contract, not a clock race.
    const bot = makeBot({ iterations: 500, seed: 'fixed', timeout: 0 });
    await bot.play();

    expect(warn).toHaveBeenCalledOnce();
    const message = warn.mock.calls[0][0] as string;
    expect(message).toContain('fixed');
    expect(message).toContain('500');
    expect(message).toContain('NOT reproducible');
    expect(message).toContain('timeout: Infinity');
  });

  it('stays silent for an UNSEEDED search — it never promised determinism', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const bot = makeBot({ iterations: 500, timeout: 0 });
    await bot.play();

    expect(warn).not.toHaveBeenCalled();
  });

  it('stays silent when a seeded search completes every requested iteration', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const bot = makeBot({ iterations: 5, seed: 'fixed', timeout: Infinity });
    await bot.play();

    expect(warn).not.toHaveBeenCalled();
  });

  it('warns only once per bot, so a long game does not flood the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const bot = makeBot({ iterations: 500, seed: 'fixed', timeout: 0 });
    await bot.play();
    await bot.play();
    await bot.play();

    expect(warn).toHaveBeenCalledOnce();
  });
});

interface SubSearch { seed?: string; rngState: string }

type BotInternals = { config: BotConfig; rng: { getState(): string } };

async function subSearchesOf(bot: MCTSBot<ChoiceGame>): Promise<SubSearch[]> {
  const subs: SubSearch[] = [];
  const proto = MCTSBot.prototype as unknown as { runSearch: () => Promise<unknown> };
  const runSearch = proto.runSearch;
  const spy = vi.spyOn(proto, 'runSearch').mockImplementation(function (this: MCTSBot<Game>) {
    const self = this as unknown as BotInternals;
    if (this !== (bot as unknown)) subs.push({ seed: self.config.seed, rngState: self.rng.getState() });
    return runSearch.call(this);
  });
  await bot.play();
  spy.mockRestore();
  return subs;
}

// timeout: Infinity bounds each search by iterations alone, so no run depends on machine load (#424).
const ITERATIONS_PER_SUB_SEARCH = 8;
const parallelBot = (seed?: string) => new MCTSBot(newGame(), ChoiceGame, 'choice', 1, {
  ...DIFFICULTY_PRESETS.hard,
  iterations: DIFFICULTY_PRESETS.hard.parallel * ITERATIONS_PER_SUB_SEARCH,
  timeout: Infinity,
  async: false,
  ...(seed === undefined ? {} : { seed }),
});

class ParityGame extends Game {
  picks: number[] = [];

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('pick')
        .chooseFrom('value', { prompt: 'Pick', choices: [1, 2, 3, 4] })
        .execute((args, ctx) => {
          const game = ctx.game as ParityGame;
          game.picks = [...game.picks, args.value as number];
          return { success: true };
        }),
    );

    this.setFlow({
      root: loop({ maxIterations: 2, do: eachPlayer({ do: actionStep({ actions: ['pick'] }) }) }),
    });
  }

  override isFinished(): boolean {
    return super.isFinished() || this.picks.length >= 4;
  }

  override getWinners() {
    if (!this.isFinished()) return [];
    const sum = this.picks.reduce((total, pick) => total + pick, 0);
    return [this.getPlayer(sum % 2 === 0 ? 1 : 2)!];
  }
}

function newParityGame(): ParityGame {
  const game = new ParityGame({ playerCount: 2, playerNames: ['Player 1', 'Player 2'], seed: 'game-seed' });
  game.startFlow();
  return game;
}

const PARITY_SEEDS = Array.from({ length: 20 }, (_, i) => `parity-${i}`);
const parityConfig = {
  ...DIFFICULTY_PRESETS.hard,
  iterations: DIFFICULTY_PRESETS.hard.parallel * ITERATIONS_PER_SUB_SEARCH,
  timeout: Infinity,
  async: false,
};
const parityBot = (seed: string) =>
  new MCTSBot(newParityGame(), ParityGame, 'parity', 1, { ...parityConfig, seed });

describe('parallel MCTS sub-search seeding (#329)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gives an unseeded parallel bot\'s sub-searches independent random seeds', async () => {
    const first = await subSearchesOf(parallelBot());
    const second = await subSearchesOf(parallelBot());

    expect(first).toHaveLength(DIFFICULTY_PRESETS.hard.parallel);
    for (const sub of [...first, ...second]) expect(sub.seed).toBeUndefined();

    const states = [...first, ...second].map(sub => sub.rngState);
    expect(new Set(states).size).toBe(states.length);
  });

  it('derives a seeded parallel bot\'s sub-searches from its seed, so the same seed searches the same way', async () => {
    const first = await subSearchesOf(parallelBot('fixture-7'));
    const second = await subSearchesOf(parallelBot('fixture-7'));
    const other = await subSearchesOf(parallelBot('fixture-8'));

    expect(first).toHaveLength(DIFFICULTY_PRESETS.hard.parallel);
    expect(second).toEqual(first);
    expect(new Set(first.map(sub => sub.rngState)).size).toBe(first.length);
    expect(other.map(sub => sub.rngState)).not.toEqual(first.map(sub => sub.rngState));
  });

  it('picks the same move every time for the same seed, and the seed decides which', async () => {
    const movesFor = async () => {
      const moves: unknown[] = [];
      for (const seed of PARITY_SEEDS) moves.push((await parityBot(seed).play())?.args.value);
      return moves;
    };
    const first = await movesFor();

    expect(new Set(first).size).toBeGreaterThan(1);
    expect(await movesFor()).toEqual(first);
  });

  it('settles a split vote by the visits the sub-searches gave each move in total', async () => {
    let splits = 0;
    for (const seed of PARITY_SEEDS) {
      const subs = await Promise.all(
        Array.from({ length: DIFFICULTY_PRESETS.hard.parallel }, (_, i) => new MCTSBot(
          newParityGame(), ParityGame, 'parity', 1,
          { ...parityConfig, iterations: ITERATIONS_PER_SUB_SEARCH, parallel: 1, seed: `${seed}-parallel-${i}` },
        ).playWithStats()),
      );
      const votes = subs.map(sub => sub.move?.args.value);
      if (new Set(votes).size < votes.length) continue;

      const visits = new Map<unknown, number>();
      for (const { stats } of subs) {
        for (const stat of stats) visits.set(stat.move.args.value, (visits.get(stat.move.args.value) ?? 0) + stat.visits);
      }
      const ranked = votes.map(vote => visits.get(vote) ?? 0);
      const most = Math.max(...ranked);
      if (ranked.filter(count => count === most).length > 1) continue;

      splits++;
      expect((await parityBot(seed).play())?.args.value).toBe(votes[ranked.indexOf(most)]);
    }
    expect(splits).toBeGreaterThanOrEqual(3);
  });

  it('does not warn about a seed when an unseeded hard bot\'s search is cut short', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const bot = new MCTSBot(newGame(), ChoiceGame, 'choice', 1, { ...DIFFICULTY_PRESETS.hard, timeout: 0 });
    expect(await bot.play()).not.toBeNull();

    expect(warn).not.toHaveBeenCalled();
  });
});
