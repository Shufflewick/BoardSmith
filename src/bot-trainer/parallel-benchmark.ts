import { Worker } from 'worker_threads';
import { cpus } from 'os';
import { extname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { createRequire } from 'module';
import type { ObjectiveWeight } from './types.js';
import type { BenchmarkConfig } from './benchmark.js';
import type {
  BenchmarkRequest,
  BenchmarkResponse,
  BenchmarkErrorResponse,
} from './benchmark-worker.js';

// tsx registers its hooks on the main thread only, so a worker run from source must register tsx itself before loading its .ts entry.
function benchmarkWorker(): { url: URL; execArgv: string[] | undefined } {
  const extension = extname(fileURLToPath(import.meta.url));
  const url = new URL(`./benchmark-worker${extension}`, import.meta.url);
  if (extension !== '.ts') return { url, execArgv: undefined };
  const registerTsx = `import { register } from ${JSON.stringify(tsxApiUrl())}; register();`;
  return {
    url,
    execArgv: [...process.execArgv, '--import', `data:text/javascript,${encodeURIComponent(registerTsx)}`],
  };
}

function tsxApiUrl(): string {
  try {
    return pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm/api')).href;
  } catch (error) {
    throw new Error(
      "Benchmark workers were asked to run from BoardSmith's TypeScript sources, which need tsx to load, " +
        'and tsx is not installed beside them. Run the benchmark through the `boardsmith` command ' +
        '(for example `boardsmith evolve-bot-weights`), which runs the built workers in an install.',
      { cause: error },
    );
  }
}

export function defaultWorkerCount(): number {
  return Math.max(1, cpus().length - 1);
}

export interface BenchmarkJob {
  weights: ObjectiveWeight[];
  config: BenchmarkConfig & { gameCount: number };
}

export type BenchmarkProgressCallback = (completed: number, total: number) => void;

// Each game is its own piece of work so a seeded job plays the same games however the pool splits them (#1307); a failure rejects, never scores 0.
export async function runParallelBenchmarks(
  gameModulePath: string,
  gameType: string,
  jobs: BenchmarkJob[],
  workerCount: number = defaultWorkerCount(),
  onProgress?: BenchmarkProgressCallback
): Promise<number[]> {
  const pieces = jobs.flatMap((job, jobIndex) =>
    job.weights.length === 0 ? [] : Array.from({ length: job.config.gameCount }, (_, game) => ({ jobIndex, game })),
  );
  const wins: number[] = new Array(jobs.length).fill(0);
  const finished: number[] = new Array(jobs.length).fill(0);
  const winRates = () => wins.map((won, job) => (finished[job] > 0 ? won / finished[job] : 0));

  if (pieces.length === 0) {
    return winRates();
  }

  const poolSize = Math.max(1, Math.min(workerCount, pieces.length));
  let completedCount = 0;
  const workQueue = pieces.map((_, index) => index);

  const { url: workerUrl, execArgv } = benchmarkWorker();

  const workers: Worker[] = [];
  const inFlightWork = new Map<Worker, number>();

  return new Promise((resolve, reject) => {
    let settled = false;
    const describePiece = (index: number) => {
      const { jobIndex, game } = pieces[index];
      return `game ${game + 1} of ${jobs[jobIndex].config.gameCount} of weight set ${jobIndex + 1} of ${jobs.length}`;
    };

    function fail(message: string): void {
      settled = true;
      terminateAllWorkers();
      reject(new Error(message));
    }

    for (let i = 0; i < poolSize; i++) {
      const worker = new Worker(workerUrl, { execArgv });
      workers.push(worker);

      worker.on('message', (message: BenchmarkResponse | BenchmarkErrorResponse) => {
        if (settled) return;
        inFlightWork.delete(worker);

        if ('error' in message) {
          fail(`Benchmark ${describePiece(message.piece)} for "${gameType}" failed: ${message.error}`);
          return;
        }
        const { jobIndex } = pieces[message.piece];
        wins[jobIndex] += message.wins;
        finished[jobIndex] += message.wins + message.losses + message.draws;

        completedCount++;
        onProgress?.(completedCount, pieces.length);

        if (completedCount >= pieces.length) {
          settled = true;
          terminateAllWorkers();
          resolve(winRates());
          return;
        }

        assignWork(worker);
      });

      worker.on('error', (error) => {
        if (settled) return;
        console.error(`Benchmark worker crashed: ${error.message}`);

        const lostIndex = inFlightWork.get(worker);
        inFlightWork.delete(worker);

        if (lostIndex !== undefined) {
          workQueue.push(lostIndex);
        }

        const idx = workers.indexOf(worker);
        if (idx !== -1) {
          workers.splice(idx, 1);
        }

        if (workers.length === 0) {
          reject(new Error('All benchmark workers crashed'));
          return;
        }

        for (const remaining of workers) {
          assignWork(remaining);
        }
      });

      // A crash emits 'error' first and has already left the pool; any other exit before the run settles (game code calling process.exit) is a failure.
      worker.on('exit', (code) => {
        if (settled || !workers.includes(worker)) return;
        const lostIndex = inFlightWork.get(worker);
        const during = lostIndex === undefined ? '' : ` while playing benchmark ${describePiece(lostIndex)}`;
        fail(`A benchmark worker for "${gameType}" stopped (exit code ${code})${during}.`);
      });
    }

    function assignWork(worker: Worker): void {
      if (inFlightWork.has(worker) || workQueue.length === 0) {
        return;
      }

      const index = workQueue.shift()!;
      inFlightWork.set(worker, index);

      const { jobIndex, game } = pieces[index];
      const request: BenchmarkRequest = {
        piece: index,
        gameModulePath,
        gameType,
        weights: jobs[jobIndex].weights,
        config: { ...jobs[jobIndex].config, game },
      };

      worker.postMessage(request);
    }

    function terminateAllWorkers(): void {
      for (const worker of workers) {
        worker.terminate().catch(() => {
          // Ignore termination errors
        });
      }
    }

    for (const worker of workers) {
      assignWork(worker);
    }
  });
}
