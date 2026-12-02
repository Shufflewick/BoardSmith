// Reached by `spawn`, never by an import: it is the far side of the process boundary it tests.
// fallow-ignore-file unused-file
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const say = (line) => writeSync(1, `${line}\n`);
const mode = process.argv[2];

if (mode === 'worker') {
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => {});
  process.on('message', (message) => message === 'stop' && process.exit(0));
  // Keeps the worker alive once its runner is gone, as a Playwright worker's teardown does.
  setInterval(() => {}, 1 << 30);
  process.send('ready');
} else if (mode === 'runner' || mode === 'crashing-runner') {
  const worker = fork(self, ['worker'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  await once(worker, 'message');
  say(`worker ${worker.pid}`);
  if (mode === 'crashing-runner') process.exit(1);
  process.on('SIGINT', async () => {
    worker.send('stop');
    await once(worker, 'exit');
    process.exit(130);
  });
} else if (mode === 'driver') {
  await import('tsx');
  const { Started } = await import('./started-processes.ts');
  const started = new Started();
  const runner = started.spawn([self, process.argv[3]], process.cwd(), {}, { ownGroup: true });
  const exited = once(runner.child, 'exit');
  const [line] = await once(runner.child.stdout, 'data');
  const workerPid = Number(/worker (\d+)/.exec(String(line))[1]);
  say(`worker ${workerPid}`);
  await exited;
  await started.finish(async () => {
    const alive = (() => {
      try {
        process.kill(workerPid, 0);
        return true;
      } catch {
        return false;
      }
    })();
    say(alive ? 'worker alive at clean-up' : 'worker gone at clean-up');
  });
}
