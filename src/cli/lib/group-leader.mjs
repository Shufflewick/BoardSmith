// Reached by `spawn` from `started-processes.ts` and `catalogue-check.ts`, never by an import.
// fallow-ignore-file unused-file
// Stdin is a pipe from the run, so if the run dies, even by SIGKILL, the pipe closes and the whole group is killed (#1646).
import { spawn } from 'node:child_process';

const child = spawn(process.execPath, process.argv.slice(2), { stdio: ['ignore', 'inherit', 'inherit'] });

// A signal to the group reaches the child too; the leader waits for the child to end so it can pass that exit on.
const wait = () => {};
process.on('SIGINT', wait);
process.on('SIGTERM', wait);

// Windows has no groups to kill; there the run's libuv job object ends this leader and its tree with the run.
if (process.platform !== 'win32') process.stdin.on('end', () => process.kill(-process.pid, 'SIGKILL')).resume();

child.on('exit', (code, signal) => {
  if (signal === null) process.exit(code);
  process.off('SIGINT', wait);
  process.off('SIGTERM', wait);
  process.kill(process.pid, signal);
});
