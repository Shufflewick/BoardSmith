import { describe, it, expect } from 'vitest';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Bundled as rules are: esbuild ESM leaves import.meta.env unset, so the mode comes from NODE_ENV.
const devBundle = (await build({
  entryPoints: [fileURLToPath(new URL('./dev.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})).outputFiles[0].text;

function devModeInWorker(env: NodeJS.ProcessEnv): Promise<{ answers: boolean[]; nodeEnvReads: number }> {
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    const real = process.env;
    let nodeEnvReads = 0;
    process.env = new Proxy(real, { get: (t, k) => { if (k === 'NODE_ENV') nodeEnvReads++; return t[k]; } });
    import('data:text/javascript;base64,' + workerData.bundle).then(({ isDevMode }) => {
      const answers = Array.from({ length: 1000 }, () => isDevMode());
      parentPort.postMessage({ answers, nodeEnvReads });
    });
  `;
  const worker = new Worker(source, { eval: true, env, workerData: { bundle: Buffer.from(devBundle).toString('base64') } });
  return new Promise((resolve, reject) => {
    worker.once('message', (result) => { void worker.terminate(); resolve(result); });
    worker.once('error', reject);
  });
}

describe('isDevMode() in a Node worker (#688)', () => {
  const { NODE_ENV: _unset, ...withoutNodeEnv } = process.env;

  it.each([
    ['production', false],
    ['development', true],
    ['test', true],
  ])('answers from NODE_ENV=%s, reading it once however often it is asked', async (mode, dev) => {
    const { answers, nodeEnvReads } = await devModeInWorker({ ...withoutNodeEnv, NODE_ENV: mode });
    expect(new Set(answers)).toEqual(new Set([dev]));
    expect(nodeEnvReads).toBe(1);
  });

  it('is development mode when NODE_ENV is unset', async () => {
    const { answers, nodeEnvReads } = await devModeInWorker(withoutNodeEnv);
    expect(new Set(answers)).toEqual(new Set([true]));
    expect(nodeEnvReads).toBe(1);
  });
});
