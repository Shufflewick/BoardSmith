import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';

export interface RunToolOptions {
  cwd: string;
}

type Output = 'inherit' | 'capture' | { log: string };

interface ToolEnd {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
}

// Pinned tools run from boardsmith's own install: their findings change between releases, so any other copy grades differently (#545).
const BOARDSMITH_TOOLS: Readonly<Record<string, string>> = {
  eslint: 'eslint',
  fallow: 'fallow',
  jscpd: 'jscpd',
};

// Found through the bin field, since a package's exports need not expose its bin script (eslint's does not).
function binScript(manifestPath: string, bin: string): string | undefined {
  const { bin: bins } = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { bin?: string | Record<string, string> };
  const script = typeof bins === 'string' ? bins : bins?.[bin];
  return script === undefined ? undefined : join(dirname(manifestPath), script);
}

function boardsmithToolScript(bin: string, pkg: string): string {
  const require = createRequire(import.meta.url);
  let manifestPath: string;
  try {
    manifestPath = require.resolve(`${pkg}/package.json`);
  } catch {
    throw new Error(
      `boardsmith depends on ${pkg}, but its install has no copy of it.\n`
      + 'Reinstall boardsmith\'s dependencies with: npm install',
    );
  }
  const script = binScript(manifestPath, bin);
  if (script === undefined) {
    throw new Error(`boardsmith's copy of ${pkg} names no ${bin} script.\nReinstall boardsmith's dependencies with: npm install`);
  }
  return script;
}

// Unpinned tools must match the workspace's vue, TypeScript and config, so they run only from its node_modules, never npx (#595).
// Their package's own script runs under this node rather than a .bin shim: a Windows .cmd shim needs cmd.exe, whose
// 8,191-character command line a chunk's test files outgrew (#2098), and which passes arguments on unquoted.
function workspaceToolScript(bin: string, cwd: string): string {
  const manifestPath = join(cwd, 'node_modules', bin, 'package.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`${bin} is not installed in this project.\nInstall it with: npm install -D ${bin}`);
  }
  const script = binScript(manifestPath, bin);
  if (script === undefined || !existsSync(script)) {
    throw new Error(
      `This project's node_modules/${bin} has no ${bin} script to run, so its install is incomplete.\n`
      + `Reinstall it with: npm install -D ${bin}`,
    );
  }
  return script;
}

export function toolCommand(bin: string, args: string[], cwd: string): { command: string; commandArgs: string[] } {
  const pkg = BOARDSMITH_TOOLS[bin];
  const script = pkg === undefined ? workspaceToolScript(bin, cwd) : boardsmithToolScript(bin, pkg);
  return { command: process.execPath, commandArgs: [script, ...args] };
}

export function fallowCommandLine(args: string[], cwd: string): string {
  const script = boardsmithToolScript('fallow', BOARDSMITH_TOOLS.fallow);
  return ['node', relative(cwd, script), ...args].join(' ');
}

function spawnTool(
  bin: string,
  args: string[],
  options: RunToolOptions & { env?: NodeJS.ProcessEnv },
  output: Output,
): Promise<ToolEnd> {
  const { command, commandArgs } = toolCommand(bin, args, options.cwd);

  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: output === 'inherit' ? 'inherit' : output === 'capture' ? ['inherit', 'pipe', 'inherit'] : ['inherit', 'pipe', 'pipe'],
    });

    // Decoded once at the end: a chunk boundary can split a UTF-8 character, and a mangled one changed a dupes baseline key (#241).
    const stdoutChunks: Buffer[] = [];
    const logged = typeof output === 'object' ? teeIntoLog(child, output.log) : undefined;
    if (output === 'capture') {
      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
    }

    child.on('error', (error) => {
      reject(new Error(`Could not start ${bin}: ${error.message}`));
    });

    child.on('close', (code, signal) => {
      const end = { code, signal, stdout: Buffer.concat(stdoutChunks).toString('utf-8') };
      if (logged === undefined) resolve(end);
      else logged.end(() => resolve(end));
    });
  });
}

function teeIntoLog(child: ChildProcess, logPath: string): ReturnType<typeof createWriteStream> {
  const log = createWriteStream(logPath, { flags: 'a' });
  child.stdout?.on('data', (chunk: Buffer) => {
    process.stdout.write(chunk);
    log.write(chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    process.stderr.write(chunk);
    log.write(chunk);
  });
  return log;
}

function exitCodeOf(end: ToolEnd): number {
  return end.signal ? 1 : end.code ?? 1;
}

export async function runTool(
  bin: string,
  args: string[],
  options: RunToolOptions,
): Promise<number> {
  return exitCodeOf(await spawnTool(bin, args, options, 'inherit'));
}

export async function runToolCapturingStdout(
  bin: string,
  args: string[],
  options: RunToolOptions,
): Promise<{ code: number; stdout: string }> {
  const end = await spawnTool(bin, args, options, 'capture');
  return { code: exitCodeOf(end), stdout: end.stdout };
}

export async function runToolLogged(
  bin: string,
  args: string[],
  options: RunToolOptions & { env: NodeJS.ProcessEnv; logPath: string },
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const { code, signal } = await spawnTool(bin, args, options, { log: options.logPath });
  return { code, signal };
}
