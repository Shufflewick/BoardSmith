import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, promises as fs, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { chunkVerifyBase } from './chunk-commits.js';
import { CHUNK_VERIFY_CHECK_NAMES, VERIFY_CHECK_NAMES, type VerifyCheckName, buildVerifyResult, writeVerifyResult } from './verify-result.js';

const IDENTITY = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false'];

export async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await fs.mkdir(dirname(join(dir, path)), { recursive: true });
    await fs.writeFile(join(dir, path), text);
  }
}

export function git(dir: string, ...args: string[]): string {
  return execFileSync('git', [...IDENTITY, ...args], { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function initRepo(dir: string): void {
  let top = '';
  try {
    top = git(dir, 'rev-parse', '--show-toplevel').trim();
  } catch {
    // Not inside a repository.
  }
  if (top !== '' && realpathSync(top) === realpathSync(dir)) return;
  git(dir, 'init', '-q', '-b', 'main');
}

function ignoreBoardsmithDir(dir: string): void {
  const exclude = resolve(dir, git(dir, 'rev-parse', '--git-path', 'info/exclude').trim());
  const text = existsSync(exclude) ? readFileSync(exclude, 'utf-8') : '';
  if (text.split('\n').includes('.boardsmith/')) return;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, `${text === '' || text.endsWith('\n') ? '' : '\n'}.boardsmith/\n`);
}

export function commitAll(dir: string, message: string): string {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
  return git(dir, 'rev-parse', 'HEAD').trim();
}

function hasCommit(dir: string): boolean {
  try {
    git(dir, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
    return true;
  } catch {
    return false;
  }
}

export async function recordPassingVerify(
  dir: string,
  { chunk, message, base }: { chunk?: string; message?: string; base?: string } = {},
): Promise<string> {
  initRepo(dir);
  ignoreBoardsmithDir(dir);
  if (chunk === undefined) {
    const commit = commitAll(dir, message ?? 'fixture: work to verify');
    await writePassing(dir, commit, { ref: 'HEAD', commit: base ?? commit }, null, VERIFY_CHECK_NAMES);
    return commit;
  }
  if (!hasCommit(dir)) commitAll(dir, 'fixture: the project before its chunks');
  const commit = commitAll(dir, message ?? `chunk-${chunk}/step-test`);
  const chunkBase = { ref: `base of chunk-${chunk}`, commit: base ?? (await chunkVerifyBase(dir, chunk)) };
  await writePassing(dir, commit, chunkBase, chunk, CHUNK_VERIFY_CHECK_NAMES);
  return commit;
}

async function writePassing(
  dir: string,
  commit: string,
  base: { ref: string; commit: string },
  chunk: string | null,
  names: readonly VerifyCheckName[],
): Promise<void> {
  const checks = names.map((name) => ({ name, passed: true, summary: `${name} passed` }));
  await writeVerifyResult(dir, buildVerifyResult({ commit, cleanTree: true, base, chunk, checks }));
}
