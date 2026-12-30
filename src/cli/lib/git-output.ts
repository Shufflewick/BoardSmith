import { execFile } from 'node:child_process';

// Every CLI git call goes through here (#531), so core.quotePath=false and the large buffer apply everywhere.
export async function gitOutput(dir: string, args: string[], options: { env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return String(await gitBytes(dir, args, options));
}

export function gitBytes(dir: string, args: string[], options: { env?: NodeJS.ProcessEnv } = {}): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotePath=false', ...args],
      { cwd: dir, maxBuffer: 256 * 1024 * 1024, env: options.env, encoding: 'buffer' },
      (error, stdout, stderr) => {
        if (error) {
          const said = String(stderr).trim();
          const message = `git ${args.join(' ')} failed: ${said || error.message.trim()}`;
          reject(Object.assign(new Error(message), { code: error.code, stderr: said }));
        } else resolvePromise(stdout);
      },
    );
  });
}

export function gitSucceeds(dir: string, args: string[]): Promise<boolean> {
  return gitOutput(dir, args).then(
    () => true,
    () => false,
  );
}

export function isGitRepo(dir: string): Promise<boolean> {
  return gitSucceeds(dir, ['rev-parse', '--show-toplevel']);
}

export async function requireGitRepo(dir: string, needs: string): Promise<void> {
  if (!(await isGitRepo(dir))) {
    throw new Error(`${dir} is not a git repository (or git is not installed).\n${needs}`);
  }
}

// Drops the variables git resets entering another repo, since a game command may run from another repo's hook or git -c alias (#1301, #1321).
export async function projectGitOutput(dir: string, args: string[]): Promise<string> {
  const env = { ...process.env };
  for (const name of (await gitOutput(dir, ['rev-parse', '--local-env-vars'])).split('\n')) delete env[name];
  return gitOutput(dir, args, { env });
}

function nulSeparated(args: string[]): string[] {
  const at = args.findIndex((arg) => !arg.startsWith('-')) + 1;
  return [...args.slice(0, at), '-z', ...args.slice(at)];
}

// Read with -z: git quotes names with quotes, backslashes, tabs or newlines in newline lists even with core.quotePath=false (#834, #1692).
export async function gitNames(dir: string, args: string[]): Promise<string[]> {
  return (await gitOutput(dir, nulSeparated(args))).split('\0').filter(Boolean);
}

// What git tracks or would add. A file it ignores was never committed, so nobody reviewed it.
export function unignoredFiles(dir: string): Promise<string[]> {
  return gitNames(dir, ['ls-files', '--cached', '--others', '--exclude-standard']);
}

export async function projectGitNames(dir: string, args: string[]): Promise<string[]> {
  return (await projectGitOutput(dir, nulSeparated(args))).split('\0').filter(Boolean);
}

export function projectGitSucceeds(dir: string, args: string[]): Promise<boolean> {
  return projectGitOutput(dir, args).then(
    () => true,
    () => false,
  );
}

export function blameHeader(line: string): { commit: string | null; origLine: number; line: number } | undefined {
  const header = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)/.exec(line);
  if (!header) return undefined;
  return { commit: /^0+$/.test(header[1]) ? null : header[1], origLine: Number(header[2]), line: Number(header[3]) };
}
