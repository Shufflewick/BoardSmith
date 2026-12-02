import type { ObjectiveWeight } from './types.js';
import { loadTrainingBundle } from './training-bundle.js';
import { runParallelBenchmarks, type BenchmarkJob } from './parallel-benchmark.js';
import { createSeededRandom, mintSeed } from '../utils/random.js';
import { generateOffspring, selectBest } from './evolution.js';

export interface WeightEvolverConfig {
  workerCount?: number;
  evolutionGenerations?: number;
  evolutionLambda?: number;
  evolutionMu?: number;
  evolutionBenchmarkGames?: number;
  benchmarkMCTSIterations?: number;
  maxActionsPerGame?: number;
  seed?: string;
  onProgress?: (message: string) => void;
}

export interface WeightEvolutionResult {
  objectives: ObjectiveWeight[];
  bestFitness: number;
  initialFitness: number;
  confirmation?: WeightConfirmation;
}

export interface WeightConfirmation {
  games: number;
  originalWinRate: number;
  candidateWinRate: number;
  accepted: boolean;
}

const CONFIRMATION_GAMES = 400;
const Z_95 = 1.645;
const INITIAL_SIGMA = 0.2;

// One-sided pooled two-proportion z-test at 5%: a pick no stronger than the original is accepted at most about 5% of the time.
function confirmsImprovement(originalWinRate: number, candidateWinRate: number, games: number): boolean {
  const pooled = (originalWinRate + candidateWinRate) / 2;
  return candidateWinRate - originalWinRate > Z_95 * Math.sqrt((2 * pooled * (1 - pooled)) / games);
}

type Defaulted = Required<Omit<WeightEvolverConfig, 'seed' | 'onProgress' | 'workerCount'>>;

export const EVOLUTION_DEFAULTS: Readonly<Defaulted> = {
  evolutionGenerations: 5,
  evolutionLambda: 20,
  evolutionMu: 5,
  evolutionBenchmarkGames: 50,
  benchmarkMCTSIterations: 100,
  maxActionsPerGame: 1000,
};

export class WeightEvolver {
  private gameModulePath: string;
  private gameType: string;
  private config: WeightEvolverConfig & Defaulted;
  private evolutionSeed: string;

  constructor(
    gameModulePath: string,
    gameType: string,
    config: WeightEvolverConfig = {}
  ) {
    this.gameModulePath = gameModulePath;
    this.gameType = gameType;
    const given = Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined));
    this.config = { ...EVOLUTION_DEFAULTS, ...given };
    this.evolutionSeed = config.seed ?? mintSeed();
  }

  async evolve(objectives: ObjectiveWeight[]): Promise<WeightEvolutionResult> {
    const bundle = await loadTrainingBundle(this.gameModulePath);
    const { gameClass, bot } = bundle.gameDefinition;
    bundle.weightedBot(gameClass, this.gameType, bot, objectives);

    this.config.onProgress?.('Benchmarking initial objectives...');

    const initialFitnesses = await runParallelBenchmarks(
      this.gameModulePath,
      this.gameType,
      [{ weights: objectives, config: this.benchmarkConfig('initial', this.config.evolutionBenchmarkGames) }],
      this.config.workerCount,
    );

    const initialFitness = initialFitnesses[0];

    const search = await this.runEvolution(objectives, initialFitness);
    return { ...(await this.confirm(objectives, search.objectives)), bestFitness: search.bestFitness, initialFitness };
  }

  // The search score is the luckiest of many, so the pick is kept only if it wins again on games the search never played (#870).
  private async confirm(
    original: ObjectiveWeight[],
    candidate: ObjectiveWeight[],
  ): Promise<{ objectives: ObjectiveWeight[]; confirmation?: WeightConfirmation }> {
    if (candidate === original) return { objectives: original };
    const progress = (completed: number, total: number) =>
      this.config.onProgress?.(`Confirming the best weights against the original: played ${completed}/${total} games`);
    progress(0, 2 * CONFIRMATION_GAMES);
    const config = this.benchmarkConfig('confirm', CONFIRMATION_GAMES);
    const [originalWinRate, candidateWinRate] = await runParallelBenchmarks(
      this.gameModulePath,
      this.gameType,
      [{ weights: original, config }, { weights: candidate, config }],
      this.config.workerCount,
      progress,
    );
    const accepted = confirmsImprovement(originalWinRate, candidateWinRate, CONFIRMATION_GAMES);
    return {
      objectives: accepted ? candidate : original,
      confirmation: { games: CONFIRMATION_GAMES, originalWinRate, candidateWinRate, accepted },
    };
  }

  private async runEvolution(
    initialObjectives: ObjectiveWeight[],
    initialFitness: number
  ): Promise<{ objectives: ObjectiveWeight[]; bestFitness: number }> {
    const { evolutionGenerations: generations, evolutionMu: mu, evolutionLambda: lambda } = this.config;
    let sigma = INITIAL_SIGMA;

    const rng = createSeededRandom(`${this.evolutionSeed}-init`);
    let parents: ObjectiveWeight[][] = [initialObjectives];

    const initialOffspring = generateOffspring([initialObjectives], mu - 1, sigma * 0.5, rng);
    parents = [...parents, ...initialOffspring];

    let bestObjectives = initialObjectives;
    let bestFitness = initialFitness;

    for (let gen = 1; gen <= generations; gen++) {
      this.config.onProgress?.(`Evolution ${gen}/${generations}: Generating ${lambda} offspring...`);

      const genRng = createSeededRandom(`${this.evolutionSeed}-gen-${gen}`);
      const offspring = generateOffspring(parents, lambda, sigma, genRng);

      const population = [...parents, ...offspring];
      const config = this.benchmarkConfig(`gen-${gen}`, this.config.evolutionBenchmarkGames);

      this.config.onProgress?.(`Evolution ${gen}/${generations}: Evaluating ${population.length} candidates...`);

      const fitnesses = await runParallelBenchmarks(
        this.gameModulePath,
        this.gameType,
        population.map((weights) => ({ weights, config })),
        this.config.workerCount,
        (completed, total) => this.config.onProgress?.(`Evolution ${gen}/${generations}: Played ${completed}/${total} games`),
      );

      for (let i = 0; i < fitnesses.length; i++) {
        if (fitnesses[i] > bestFitness) {
          bestFitness = fitnesses[i];
          bestObjectives = population[i];
        }
      }

      parents = selectBest(population, fitnesses, mu);

      sigma *= 0.9;

      this.config.onProgress?.(`Evolution ${gen}/${generations}: Best fitness ${(bestFitness * 100).toFixed(1)}%`);
    }

    return { objectives: bestObjectives, bestFitness };
  }

  private benchmarkConfig(stage: string, gameCount: number): BenchmarkJob['config'] {
    const seed = `${this.evolutionSeed}-${stage}`;
    return {
      gameCount,
      mctsIterations: this.config.benchmarkMCTSIterations,
      maxActions: this.config.maxActionsPerGame,
      ...(this.config.seed === undefined ? { seed, timeout: 30000 } : { seed, reproducible: true }),
    };
  }
}
