import { execFile } from 'node:child_process';

/**
 * Runs git in `dir` and returns its stdout. Every CLI command runs git through this (#531), so
 * paths come back as written (`core.quotePath=false`) everywhere, a path with non-ASCII characters
 * read here matches the same path read anywhere else, and a whole-project diff or listing fits in
 * the buffer. A non-zero exit rejects with an error naming the git command and what git said,
 * carrying git's exit status as `code` for a caller that tells one non-zero exit from another, and
 * what git said as `stderr` for a caller that shows it without the command.
 * `options.env` replaces the inherited environment, as `execFile`'s does.
 */
export function gitOutput(dir: string, args: string[], options: { env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotePath=false', ...args],
      { cwd: dir, maxBuffer: 256 * 1024 * 1024, env: options.env },
      (error, stdout, stderr) => {
        if (error) {
          const said = String(stderr).trim();
          const message = `git ${args.join(' ')} failed: ${said || error.message.trim()}`;
          reject(Object.assign(new Error(message), { code: error.code, stderr: said }));
        } else resolvePromise(String(stdout));
      },
    );
  });
}

/**
 * Whether git exits zero, for a yes/no question (`merge-base --is-ancestor`, `check-ignore -q`,
 * `rev-parse --verify`) where a non-zero exit is the answer "no", not a failure.
 */
export function gitSucceeds(dir: string, args: string[]): Promise<boolean> {
  return gitOutput(dir, args).then(
    () => true,
    () => false,
  );
}

/** Whether `dir` is inside a git repository; false too when git is not installed. */
export function isGitRepo(dir: string): Promise<boolean> {
  return gitSucceeds(dir, ['rev-parse', '--show-toplevel']);
}

/**
 * Throws unless `dir` is inside a git repository, naming `dir` and following with `needs`, the
 * caller's own sentence saying what it needs git history for and how to run it.
 */
export async function requireGitRepo(dir: string, needs: string): Promise<void> {
  if (!(await isGitRepo(dir))) {
    throw new Error(`${dir} is not a git repository (or git is not installed).\n${needs}`);
  }
}

/**
 * Runs git in the project's own repository at `dir`: without the variables git clears when it enters
 * another one, such as an inherited GIT_DIR or a core.hooksPath passed down in GIT_CONFIG_PARAMETERS
 * (#1301, #1321). For a command run on a game project, which may be started from inside another
 * repository's hook or `git -c` alias.
 */
export async function projectGitOutput(dir: string, args: string[]): Promise<string> {
  const env = { ...process.env };
  for (const name of (await gitOutput(dir, ['rev-parse', '--local-env-vars'])).split('\n')) delete env[name];
  return gitOutput(dir, args, { env });
}

/** `args` with `-z` after the git subcommand, so the paths it lists come NUL-separated. */
function nulSeparated(args: string[]): string[] {
  const at = args.findIndex((arg) => !arg.startsWith('-')) + 1;
  return [...args.slice(0, at), '-z', ...args.slice(at)];
}

/**
 * The paths a git command lists (`diff --name-only`, `ls-files`, `log --name-only`), read with `-z`:
 * git quotes a name holding a quote, backslash, tab or newline in a newline-separated list even with
 * `core.quotePath=false`, and never in a NUL-separated one (#834, #1692).
 */
export async function gitNames(dir: string, args: string[]): Promise<string[]> {
  return (await gitOutput(dir, nulSeparated(args))).split('\0').filter(Boolean);
}

/** `gitNames`, in the project's own repository as `projectGitOutput` runs it. */
export async function projectGitNames(dir: string, args: string[]): Promise<string[]> {
  return (await projectGitOutput(dir, nulSeparated(args))).split('\0').filter(Boolean);
}

/** `gitSucceeds`, in the project's own repository as `projectGitOutput` runs it. */
export function projectGitSucceeds(dir: string, args: string[]): Promise<boolean> {
  return projectGitOutput(dir, args).then(
    () => true,
    () => false,
  );
}

/**
 * A `git blame --porcelain` (or `--line-porcelain`) header line: the commit, the line's number in
 * that commit's copy of the file, and its number in the file as it is now; undefined for any other line. A hash is 40 characters in a SHA-1
 * repository and 64 in a SHA-256 one, and a line not committed yet has an all-zero hash.
 */
export function blameHeader(line: string): { commit: string | null; origLine: number; line: number } | undefined {
  const header = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)/.exec(line);
  if (!header) return undefined;
  return { commit: /^0+$/.test(header[1]) ? null : header[1], origLine: Number(header[2]), line: Number(header[3]) };
}
