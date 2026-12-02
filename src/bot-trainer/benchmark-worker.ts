// Imports no engine of its own, so the bot plays on the engine the game's training bundle was built with (#697).
import { parentPort } from 'worker_threads';
import type { ObjectiveWeight } from './types.js';
import type { BenchmarkConfig, BenchmarkResult } from './benchmark.js';
import { loadTrainingBundle } from './training-bundle.js';

if (!parentPort) {
  throw new Error('benchmark-worker.ts must be run as a worker thread');
}

export interface BenchmarkRequest {
  piece: number;
  gameModulePath: string;
  gameType: string;
  weights: ObjectiveWeight[];
  config: BenchmarkConfig;
}

export type BenchmarkResponse = BenchmarkResult & { piece: number };

export interface BenchmarkErrorResponse {
  piece: number;
  error: string;
}

parentPort.on('message', async (request: BenchmarkRequest) => {
  const { piece, gameModulePath, gameType, weights, config } = request;

  try {
    const bundle = await loadTrainingBundle(gameModulePath);

    const result = await bundle.benchmarkBot(
      bundle.gameDefinition.gameClass,
      gameType,
      bundle.gameDefinition.bot,
      weights,
      config,
    );

    const response: BenchmarkResponse = { ...result, piece };
    parentPort!.postMessage(response);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`Benchmark worker error for piece ${piece}: ${errorMessage}`);

    const errorResponse: BenchmarkErrorResponse = {
      piece,
      error: errorMessage,
    };
    parentPort!.postMessage(errorResponse);
  }
});
