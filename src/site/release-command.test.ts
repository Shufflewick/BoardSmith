import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { release, requireMerged, type ReleaseRun } from './release-command.js';
import type { ReleaseKey } from './r2.js';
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

async function run(dir: string, options: { to?: string; answers?: string[] } = {}) {
  const said: string[] = [];
  const asked: { question: string; hidden: boolean }[] = [];
  const added: string[] = [];
  const keys: ReleaseKey[] = [];
  const answers = [...(options.answers ?? [])];
  const using: ReleaseRun = {
    ask: async (question, { hidden = false } = {}) => {
      asked.push({ question, hidden });
      return answers.shift()!;
    },
    say: (line) => said.push(line),
    bucket: async (key) => {
      keys.push(key);
      return async (file) => void added.push(file);
    },
  };
  const error = await release(dir, options.to, using).then(() => undefined, (thrown: Error) => thrown.message);
  return { said: said.join('\n'), asked, added, keys, error };
}

// Only BoardSmith's owner releases, from a Mac.
const WINDOWS = process.platform === 'win32';

const endpoint = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';
const plain = packageWith('plain');
const releaseAll = () => Promise.all([
  run(packageWith('released'), { answers: [endpoint, 'key-id', 'hidden-secret'] }),
  run(packageWith('folder'), { to: join(root, 'copy') }),
  run(packageWith('stopped'), { answers: [''] }),
  run(packageWith('no-key-id'), { answers: [endpoint, ''] }),
  run(packageWith('no-secret'), { answers: [endpoint, 'key-id', ''] }),
  run(packageWith('endpoint'), { answers: ['http://example.com', 'key-id', 'hidden-secret'] }),
  run(packageWith('picture', { 'card.png': 'png' }), { answers: [endpoint, 'key-id', 'hidden-secret'] }),
  run(packageWith('ignored', { 'package.json': JSON.stringify({ name: '@boardsmith/engine', version: '0.2.0', files: ['*.js'] }), 'scratch.js': '', '.gitignore': 'scratch.js\n' }), { answers: [endpoint, 'key-id', 'hidden-secret'] }),
]);
const [released, toFolder, stopped, noKeyId, noSecret, wrongEndpoint, withPicture, withIgnored] = WINDOWS ? ([] as unknown as Awaited<ReturnType<typeof releaseAll>>) : await releaseAll();

describe.skipIf(WINDOWS)('boardsmith release', () => {
  it('shows every file, the version and the size, then releases with the key the owner pastes', () => {
    expect(released.error).toBeUndefined();
    expect(released.said).toMatch(/index\.js/);
    expect(released.said).toMatch(/0\.2\.0/);
    expect(released.said).toMatch(/can never be changed or removed/);
    expect(released.keys).toEqual([{ endpoint, keyId: 'key-id', secret: 'hidden-secret' }]);
    expect(released.added).toEqual(['tarballs/engine-0.2.0.tgz', 'manifests/0.2.0.json']);
  });

  it('hides the secret as it is pasted, and never says it', () => {
    expect(released.asked.map(({ hidden }) => hidden)).toEqual([false, false, true]);
    expect(released.said).not.toContain('hidden-secret');
  });

  it('releases nothing when any part of the key is empty, or its address is not the bucket\'s', () => {
    for (const run of [stopped, noKeyId, noSecret]) expect(run).toMatchObject({ added: [], keys: [], error: expect.stringMatching(/empty.*Nothing was made public/) });
    expect(wrongEndpoint).toMatchObject({ added: [], keys: [], error: expect.stringMatching(/r2\.cloudflarestorage\.com/) });
  });

  it('refuses a package with a file it should not ship, before it asks for the key', () => {
    expect(withPicture).toMatchObject({ added: [], asked: [], error: expect.stringMatching(/card\.png/) });
  });

  it('refuses a file git ignores, which nobody reviewed, before it asks for the key', () => {
    expect(withIgnored).toMatchObject({ added: [], asked: [], error: expect.stringMatching(/scratch\.js is ignored by git/) });
    expect(withIgnored.error).not.toMatch(/index\.js/);
  });

  it('releases to a folder without a key, for a private copy of the site', () => {
    expect(toFolder).toMatchObject({ error: undefined, asked: [], added: [] });
    expect(readdirSync(join(root, 'copy')).sort()).toEqual(['manifests', 'tarballs']);
  });
});

describe('what may be released or deployed', () => {
  git(plain, 'add', '.');
  git(plain, 'commit', '-q', '-m', 'one');
  const origin = join(root, 'origin.git');
  git(root, 'clone', '-q', '--bare', plain, origin);
  git(plain, 'remote', 'add', 'origin', origin);

  it('is only main as origin has it, with nothing uncommitted', async () => {
    await expect(requireMerged(plain)).resolves.toBeUndefined();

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
