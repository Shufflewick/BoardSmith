// Workers play in production mode whatever --jobs is, so every job count prints the same bytes; NODE_ENV is set per worker only.
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { SingleGameResult } from '../../sim/play-game.js';
import type { ShardRequest } from './sim-shard.js';

const WORKER_SOURCE = `
const { workerData, parentPort } = require('node:worker_threads');
import(workerData.bundleUrl)
  .then((bundle) => bundle.playShard(bundle, workerData.request))
  .then((games) => parentPort.postMessage(games));
`;

function resultsOf(worker: Worker): Promise<SingleGameResult[]> {
  return new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`A simulation worker stopped (exit code ${code}) before it sent its games.`)));
  });
}

export async function playOnWorkers(
  bundlePath: string,
  request: ShardRequest,
  jobs: number,
  mode: 'production' | 'development',
): Promise<SingleGameResult[]> {
  const count = Math.min(jobs, request.games.length);
  const bundleUrl = pathToFileURL(bundlePath).href;
  const started = Array.from({ length: count }, (_, w) => {
    const games = request.games.filter((_game, i) => i % count === w);
    return new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { bundleUrl, request: { ...request, games } },
      env: { ...process.env, NODE_ENV: mode },
    });
  });
  try {
    const shares = await Promise.all(started.map(resultsOf));
    return request.games.map((_, i) => shares[i % count][Math.floor(i / count)]);
  } finally {
    await Promise.all(started.map((worker) => worker.terminate()));
  }
}
