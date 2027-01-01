import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { release, requireMerged, withMergedCopy, type ReleaseRun } from './release-command.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';

const root = tempTree('bs-release-command-');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });

function packageWith(name: string, files: Record<string, string> = {}): string {
  const dir = join(root, name);
  mkdirSync(dir);
  for (const [path, text] of Object.entries({ 'package.json': JSON.stringify({ name: '@boardsmith/engine', version: '0.2.0' }), 'index.js': 'export {};\n', ...files })) writeFileSync(join(dir, path), text);
  git(dir, 'init', '-q', '-b', 'main');
  return dir;
}

async function run(dir: string, { named, to, answer }: { named?: string; to?: string; answer?: string } = {}) {
  const said: string[] = [];
  const asked: string[] = [];
  const added: string[] = [];
  let opened = 0;
  const using: ReleaseRun = {
    named,
    to,
    ask: answer === undefined ? undefined : async (question) => (asked.push(question), answer),
    say: (line) => said.push(line),
    bucket: async () => {
      opened += 1;
      return async (file) => void added.push(file);
    },
  };
  const error = await release(dir, using).then(() => undefined, (thrown: Error) => thrown.message);
  return { said: said.join('\n'), asked, added, opened, error };
}

// Only BoardSmith's owner releases, from a Mac.
const WINDOWS = process.platform === 'win32';

const plain = packageWith('plain');
const releaseAll = () => Promise.all([
  run(packageWith('named'), { named: '0.2.0' }),
  run(packageWith('answered'), { answer: 'yes' }),
  run(packageWith('unnamed')),
  run(packageWith('misnamed'), { named: '0.1.0' }),
  run(packageWith('stopped'), { answer: 'no' }),
  run(packageWith('folder'), { to: join(root, 'copy') }),
  run(packageWith('misnamed-folder'), { to: join(root, 'no-copy'), named: '0.1.0' }),
  run(packageWith('picture', { 'card.png': 'png' }), { named: '0.2.0' }),
  run(packageWith('ignored', { 'package.json': JSON.stringify({ name: '@boardsmith/engine', version: '0.2.0', files: ['*.js'] }), 'scratch.js': '', '.gitignore': 'scratch.js\n' }), { named: '0.2.0' }),
]);
const [named, answered, unnamed, misnamed, stopped, toFolder, misnamedFolder, withPicture, withIgnored] = WINDOWS ? ([] as unknown as Awaited<ReturnType<typeof releaseAll>>) : await releaseAll();

describe.skipIf(WINDOWS)('boardsmith release', () => {
  it('shows every file, the version and the size, then releases the version the command names, with nobody to ask', () => {
    expect(named.error).toBeUndefined();
    expect(named.said).toMatch(/index\.js/);
    expect(named.said).toMatch(/0\.2\.0/);
    expect(named.said).toMatch(/can never be changed or removed/);
    expect(named.added).toEqual(['tarballs/engine-0.2.0.tgz', 'manifests/0.2.0.json']);
  });

  it('asks at a terminal, and releases on a yes', () => {
    expect(answered).toMatchObject({ error: undefined, asked: [expect.stringContaining('0.2.0')], added: named.added });
  });

  it('reaches the bucket only after a yes to this version', () => {
    for (const refused of [unnamed, misnamed, stopped]) expect(refused).toMatchObject({ opened: 0, added: [], error: expect.stringMatching(/Nothing was made public/) });
    expect(unnamed.error).toContain('boardsmith release 0.2.0');
  });

  it('refuses a package with a file it should not ship, before it reaches the bucket', () => {
    expect(withPicture).toMatchObject({ opened: 0, error: expect.stringMatching(/card\.png/) });
  });

  it('refuses a file git ignores, which nobody reviewed, before it reaches the bucket', () => {
    expect(withIgnored).toMatchObject({ opened: 0, error: expect.stringMatching(/scratch\.js is ignored by git/) });
    expect(withIgnored.error).not.toMatch(/index\.js/);
  });

  it('releases to a folder without a yes or a login, for a private copy of the site', () => {
    expect(toFolder).toMatchObject({ error: undefined, asked: [], opened: 0 });
    expect(readdirSync(join(root, 'copy')).sort()).toEqual(['manifests', 'tarballs']);
  });

  it('releases to no folder when the command names another version', () => {
    expect(misnamedFolder.error).toMatch(/names 0\.1\.0/);
    expect(existsSync(join(root, 'no-copy'))).toBe(false);
  });
});

describe('what may be released or deployed', () => {
  git(plain, 'add', '.');
  git(plain, 'commit', '-q', '-m', 'one');
  const origin = join(root, 'origin.git');
  git(root, 'clone', '-q', '--bare', plain, origin);
  git(plain, 'remote', 'add', 'origin', origin);

  it('is a copy of the merged commit, which nothing done to the checkout changes, without what git ignores (#2269)', async () => {
    writeFileSync(join(plain, '.git', 'info', 'exclude'), 'ignored.md\n');
    writeFileSync(join(plain, 'ignored.md'), 'never reviewed');
    let copied = '';
    await withMergedCopy(plain, async (copy, commit) => {
      copied = copy;
      expect(commit).toBe(String(git(plain, 'rev-parse', 'main')));
      writeFileSync(join(plain, 'index.js'), 'changed');
      expect(readFileSync(join(copy, 'index.js'), 'utf8')).toBe('export {};\n');
      expect(readdirSync(copy).sort()).toEqual(['.git', 'index.js', 'package.json']);
    });
    expect(existsSync(copied)).toBe(false);
    expect(await rejectionMessage(withMergedCopy(plain, async () => {}))).toMatch(/uncommitted/);
    git(plain, 'checkout', '-q', 'index.js');
  });

  it('is only main as origin has it, with nothing uncommitted', async () => {

    writeFileSync(join(plain, 'draft.md'), 'not yet');
    git(plain, 'config', 'status.showUntrackedFiles', 'no');
    expect(await rejectionMessage(requireMerged(plain))).toMatch(/uncommitted/);
    rmSync(join(plain, 'draft.md'));

    writeFileSync(join(plain, 'index.js'), 'changed');
    expect(await rejectionMessage(requireMerged(plain))).toMatch(/uncommitted/);

    git(plain, 'commit', '-qam', 'two');
    expect(await rejectionMessage(requireMerged(plain))).toMatch(/main/);
  });
});
