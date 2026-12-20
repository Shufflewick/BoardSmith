import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { boardsmithPackageRoot } from './boardsmith-version.js';
import { collectOutput } from './child-output.js';
import { freePort } from './free-port.js';
import { onStopSignal, requestStop } from './process-tree.js';
import type { VerifyCheckOutcome } from './verify-result.js';

// A hang guard, not a budget.
const DEV_READY_MS = 180_000;

const STOP_GRACE_MS = 15_000;

export const groupLeader = () => join(boardsmithPackageRoot(), 'src', 'cli', 'lib', 'group-leader.mjs');

const PORT_ATTEMPTS = 3;

export const tail = (output: string, lines = 12) => output.trim().split('\n').slice(-lines).join('\n');

export class Started {
  readonly children: ChildProcess[] = [];
  private readonly groups = new Set<ChildProcess>();
  private interruptedBy: NodeJS.Signals | undefined;
  private signalled: (signal: NodeJS.Signals) => void = () => {};
  readonly interrupted = new Promise<NodeJS.Signals>((resolve) => (this.signalled = resolve));
  private readonly releaseSignals = onStopSignal((signal) => {
    this.interruptedBy ??= signal;
    this.signalled(signal);
    this.stopAll().catch(() => {});
  });

  // With ownGroup the child leads its own process group, so a signal to this run's group cannot end it before its children (#1648).
  spawn(
    args: string[],
    cwd: string,
    env: Record<string, string | undefined> = {},
    { ownGroup = false }: { ownGroup?: boolean } = {},
  ): { child: ChildProcess; output: () => string } {
    if (this.interruptedBy !== undefined) throw new Error(`The run was interrupted (${this.interruptedBy}).`);
    const environment: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0' };
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete environment[name];
      else environment[name] = value;
    }
    // Windows has no process groups; there libuv's job object ends a child's whole tree with it, and IPC carries the stop a signal would.
    const group = ownGroup && !isWindows;
    const child = group
      ? spawn(process.execPath, [groupLeader(), ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: environment, detached: true })
      : spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe', ...(isWindows && !ownGroup ? ['ipc' as const] : [])], env: environment });
    this.children.push(child);
    if (group) this.groups.add(child);
    return { child, output: collectOutput(child) };
  }

  get pids(): number[] {
    return this.children.map((child) => child.pid).filter((pid): pid is number => pid !== undefined);
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.children.map((child) => stop(child, this.groups.has(child))));
  }

  async finish(cleanUp: () => Promise<void>): Promise<void> {
    try {
      await this.stopAll();
      await cleanUp();
    } finally {
      this.releaseSignals();
    }
    if (this.interruptedBy !== undefined) process.kill(process.pid, this.interruptedBy);
  }
}

const isWindows = process.platform === 'win32';

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

const GROUP_CHECK_MS = 50;

function signalChild(child: ChildProcess, group: boolean, signal: NodeJS.Signals): boolean {
  if (!group) return child.kill(signal);
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid!, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

export async function killGroup(child: ChildProcess): Promise<void> {
  // A Windows leader's tree sits in its libuv job object, which the system ends with it.
  if (isWindows) return;
  // A hang guard, not a budget: SIGKILL ends a process at once unless the system is stuck.
  for (let waited = 0; signalChild(child, true, 'SIGKILL'); waited += GROUP_CHECK_MS) {
    if (waited >= STOP_GRACE_MS) {
      throw new Error(`A process the run started (in group ${child.pid}) did not stop after SIGKILL. Stop it by its pid, then run the check again.`);
    }
    await sleep(GROUP_CHECK_MS);
  }
}

async function stop(child: ChildProcess, group: boolean): Promise<void> {
  if (running(child)) {
    const exited = once(child, 'exit');
    if (group) signalChild(child, group, 'SIGINT');
    else requestStop(child, 'SIGINT');
    const killer = setTimeout(() => signalChild(child, group, 'SIGKILL'), STOP_GRACE_MS);
    await exited;
    clearTimeout(killer);
  }
  // A worker its leader left behind (a runner that crashed) would go on writing into what the run removes next.
  if (group) await killGroup(child);
}

export async function startDev(started: Started, cwd: string, flags: readonly string[] = []): Promise<string | VerifyCheckOutcome> {
  const bin = join(boardsmithPackageRoot(), 'bin', 'boardsmith.js');
  for (let attempt = 1; ; attempt++) {
    const port = await freePort();
    const dev = started.spawn([bin, 'dev', '--port', String(port), '--no-open', ...flags], cwd);
    const ready = await new Promise<boolean>((resolve) => {
      const guard = setTimeout(() => resolve(false), DEV_READY_MS);
      const check = () => {
        if (dev.output().includes('Ready!')) {
          clearTimeout(guard);
          resolve(true);
        }
      };
      dev.child.stdout?.on('data', check);
      dev.child.on('exit', () => {
        clearTimeout(guard);
        resolve(false);
      });
    });
    if (ready) return `http://127.0.0.1:${port}`;
    if (/already in use/.test(dev.output()) && attempt < PORT_ATTEMPTS) continue;
    const why = running(dev.child) ? `did not say it was ready within ${DEV_READY_MS / 1000}s` : 'stopped before it was ready';
    return {
      passed: false,
      summary: `\`boardsmith dev\` ${why}. Its last output: ${tail(dev.output()).replace(/\s*\n\s*/g, ' ')}`,
      next: 'Run `boardsmith dev` to see it fail, fix what it names, then run the check again.',
    };
  }
}
