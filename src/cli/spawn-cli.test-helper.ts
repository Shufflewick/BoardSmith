// A real spawn: cli.ts's top-level catch and exit code are only exercised by a real process exit.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const execFileAsync = promisify(execFile);

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const CLI_BIN = join(REPO_ROOT, 'bin', 'boardsmith.js');

const PIPELINE_BIN = join(REPO_ROOT, 'bin', 'boardsmith-pipeline.js');

export interface SpawnResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function spawnCli(args: string[], cwd: string = REPO_ROOT, env: NodeJS.ProcessEnv = process.env): Promise<SpawnResult> {
  return spawnBin(CLI_BIN, args, cwd, env);
}

export async function spawnPipelineCli(args: string[], cwd: string = REPO_ROOT): Promise<SpawnResult> {
  return spawnBin(PIPELINE_BIN, args, cwd);
}

async function spawnBin(bin: string, args: string[], cwd: string, baseEnv: NodeJS.ProcessEnv = process.env): Promise<SpawnResult> {
  try {
    // vitest sets FORCE_TTY="" in its workers, and the vitest a CLI starts reads any FORCE_TTY as a terminal and prints colours.
    const { FORCE_TTY: _workerTty, ...env } = baseEnv;
    // vitest colours its output on Windows even off a terminal, so the run is told plainly to print none.
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], { cwd, env: { ...env, NO_COLOR: '1' } });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}
