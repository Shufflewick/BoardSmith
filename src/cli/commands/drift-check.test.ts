import { DESIGN_DIR } from '../lib/project-paths.js';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { promises as fs } from 'node:fs';
import { execSync, execFile as execFileImport } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { diffedFilesSince, driftCheckCommand, UNRESOLVABLE } from './drift-check.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { holdableNames } from '../../testing/holdable-names.test-helper.js';

// Mocked, not spied: node:child_process exports are non-configurable, so vi.spyOn throws.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});
const execFileMock = vi.mocked(execFileImport);

let dir: string;
let logSpy: MockInstance<typeof console.log>;

beforeEach(async () => {
  dir = tempTree('bs-drift-check-');
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(async () => {
  logSpy.mockRestore();
  vi.restoreAllMocks();
});

async function twoCommitRepo(): Promise<{ repoDir: string; firstSha: string; secondSha: string }> {
  const repoDir = join(dir, 'proj');
  await fs.mkdir(repoDir, { recursive: true });
  execSync('git init', { cwd: repoDir, stdio: 'ignore' });
  // git commit starts detached auto-maintenance that can rewrite .git/objects while a test reads it (#588).
  execSync('git config maintenance.auto false', { cwd: repoDir, stdio: 'ignore' });

  await fs.writeFile(join(repoDir, 'kept.txt'), 'v1\n');
  await fs.writeFile(join(repoDir, 'deleted.txt'), 'gone soon\n');
  await fs.writeFile(join(repoDir, 'untouched.txt'), 'never changes\n');
  execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
  execSync('git -c user.email=t@t -c user.name=t commit -m first', { cwd: repoDir, stdio: 'ignore' });
  const firstSha = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();

  await fs.writeFile(join(repoDir, 'kept.txt'), 'v2\n');
  await fs.rm(join(repoDir, 'deleted.txt'));
  execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
  execSync('git -c user.email=t@t -c user.name=t commit -m second', { cwd: repoDir, stdio: 'ignore' });
  const secondSha = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();

  return { repoDir, firstSha, secondSha };
}

describe('diffedFilesSince', () => {
  it('returns exactly the files changed by the second commit, and nothing else', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    const result = await diffedFilesSince(repoDir, firstSha);
    expect(result).not.toBe(UNRESOLVABLE);
    expect((result as string[]).sort()).toEqual(['deleted.txt', 'kept.txt']);
    expect(result).not.toContain('untouched.txt');
  });

  it('returns a name git would quote as it is written (#1692)', async () => {
    const { repoDir, secondSha } = await twoCommitRepo();
    const [quoted] = holdableNames(['a"b\\c.txt', 'a\u00e9b.txt']);
    await fs.writeFile(join(repoDir, quoted), 'quoted\n');
    execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
    execSync('git -c user.email=t@t -c user.name=t commit -m third', { cwd: repoDir, stdio: 'ignore' });
    expect(await diffedFilesSince(repoDir, secondSha)).toEqual([quoted]);
  });

  it('a file deleted in the second commit appears in the returned list', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    const result = await diffedFilesSince(repoDir, firstSha);
    expect(result).toContain('deleted.txt');
  });

  it('runs git with cwd = the passed project directory — a second, unrelated temp repo proves the diff did not run against BoardSmith', async () => {
    const { repoDir, firstSha, secondSha } = await twoCommitRepo();

    const result = await diffedFilesSince(repoDir, firstSha);
    expect(result).not.toBe(UNRESOLVABLE);
    expect((result as string[]).sort()).toEqual(['deleted.txt', 'kept.txt']);

    expect(firstSha).not.toEqual(secondSha);
    expect(firstSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('a syntactically valid but unresolvable hash returns the unresolvable sentinel rather than throwing', async () => {
    const { repoDir } = await twoCommitRepo();
    const result = await diffedFilesSince(repoDir, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
    expect(result).toBe(UNRESOLVABLE);
  });

  it('rejects a flag-shaped value BEFORE any git invocation — git is never called with it', async () => {
    const { repoDir } = await twoCommitRepo();
    execFileMock.mockClear();

    const result = await diffedFilesSince(repoDir, '--upload-pack=touch /tmp/pwned');

    expect(result).toBe(UNRESOLVABLE);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('rejects other non-hash-shaped strings (too short, non-hex, empty) without invoking git', async () => {
    const { repoDir } = await twoCommitRepo();
    execFileMock.mockClear();

    expect(await diffedFilesSince(repoDir, 'zzzzzzz')).toBe(UNRESOLVABLE);
    expect(await diffedFilesSince(repoDir, 'abc')).toBe(UNRESOLVABLE);
    expect(await diffedFilesSince(repoDir, '')).toBe(UNRESOLVABLE);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('a valid 7-char short hash resolves the same as the full 40-char hash', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    const shortSha = firstSha.slice(0, 7);
    const result = await diffedFilesSince(repoDir, shortSha);
    expect(result).not.toBe(UNRESOLVABLE);
    expect((result as string[]).sort()).toEqual(['deleted.txt', 'kept.txt']);
  });
});

describe('driftCheckCommand — tool-failure preconditions', () => {
  it('a project directory that is not a git repo throws an actionable one-line error, not a finding', async () => {
    const notGit = join(dir, 'not-a-repo');
    await fs.mkdir(join(notGit, DESIGN_DIR, 'chunks'), { recursive: true });
    await expect(driftCheckCommand({ project: notGit })).rejects.toThrow(/not a git repository/);
  });
});

interface ManifestRow {
  files: string;
  status: string;
}

async function makeChunk(
  repoDir: string,
  slug: string,
  opts: { hash?: string; manifestRows?: ManifestRow[]; manifestProse?: string; noManifest?: boolean } = {},
): Promise<void> {
  const chunkDir = join(repoDir, DESIGN_DIR, 'chunks', slug);
  await fs.mkdir(chunkDir, { recursive: true });

  const manifestBody =
    opts.manifestProse ??
    ['| File | Status |', '|---|---|', ...(opts.manifestRows ?? []).map((r) => `| ${r.files} | ${r.status} |`)].join(
      '\n',
    );

  const parts = [`# Chunk: ${slug}`, '', 'Status: verified', ''];
  if (!opts.noManifest) {
    parts.push('## Build Manifest', '', manifestBody, '');
  }
  if (opts.hash !== undefined) {
    parts.push('## Verified Commit Hash', '', opts.hash, '');
  }

  await fs.writeFile(join(chunkDir, 'CHUNK.md'), parts.join('\n'));
}

async function snapshotProject(root: string): Promise<Record<string, string>> {
  const files: string[] = [];
  async function walk(current: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files.push(full);
    }
  }
  await walk(root);
  files.sort();
  const snapshot: Record<string, string> = {};
  for (const f of files) {
    snapshot[f.slice(root.length)] = createHash('sha256').update(await fs.readFile(f)).digest('hex');
  }
  return snapshot;
}

async function plantTwoLooseObjectsUnder17(repoDir: string): Promise<void> {
  const blobId = (content: string): string =>
    createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0${content}`).digest('hex');
  let planted = 0;
  for (let i = 0; planted < 2; i++) {
    const content = `sample ${i}\n`;
    if (blobId(content).startsWith('17')) await fs.writeFile(join(repoDir, `sampled-${planted++}.txt`), content);
  }
}

// Each test commits in git repositories of its own, which under full-suite load on Windows passes Vitest's default. A hang guard, not a budget.
describe('driftCheckCommand', { timeout: 30_000 }, () => {
  it('a chunk whose manifest file changed since its verified hash reports chunk-code-drifted, naming the file', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'kept-chunk', {
      hash: firstSha,
      manifestRows: [{ files: 'kept.txt', status: 'NEW' }],
    });
    execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
    execSync('git -c user.email=t@t -c user.name=t commit -m chunk', { cwd: repoDir, stdio: 'ignore' });

    const result = await driftCheckCommand({ project: repoDir });

    const drifted = result.chunks.find((c) => c.chunk === 'kept-chunk');
    expect(drifted?.state).toBe('drifted');
    expect(drifted?.changedFiles).toContain('kept.txt');

    const finding = result.findings.find((f) => f.kind === 'chunk-code-drifted' && f.chunk === 'kept-chunk');
    expect(finding?.detail).toContain('kept.txt');
    expect(finding?.detail).toContain(firstSha);
  });

  it('a manifest file with non-ASCII letters that changed since the verified hash is reported drifted (#1113)', async () => {
    const { repoDir } = await twoCommitRepo();
    await fs.mkdir(join(repoDir, 'règles'));
    await fs.writeFile(join(repoDir, 'règles/a.ts'), 'v1\n');
    execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
    execSync('git -c user.email=t@t -c user.name=t commit -m rules', { cwd: repoDir, stdio: 'ignore' });
    const rulesSha = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
    await fs.writeFile(join(repoDir, 'règles/a.ts'), 'v2\n');
    await makeChunk(repoDir, 'rules-chunk', { hash: rulesSha, manifestRows: [{ files: 'règles/a.ts', status: 'NEW' }] });
    execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
    execSync('git -c user.email=t@t -c user.name=t commit -m edit', { cwd: repoDir, stdio: 'ignore' });

    const chunk = (await driftCheckCommand({ project: repoDir })).chunks.find((c) => c.chunk === 'rules-chunk');
    expect(chunk?.state).toBe('drifted');
    expect(chunk?.changedFiles).toEqual(['règles/a.ts']);
  });

  it.each(['./kept.txt', '../kept.txt'])(
    'a manifest row written %s still detects the change git reports as kept.txt (#822)',
    async (row) => {
      const { repoDir, firstSha } = await twoCommitRepo();
      await makeChunk(repoDir, 'dotted-chunk', { hash: firstSha, manifestRows: [{ files: row, status: 'NEW' }] });

      const result = await driftCheckCommand({ project: repoDir });

      const chunk = result.chunks.find((c) => c.chunk === 'dotted-chunk');
      expect(chunk?.state).toBe('drifted');
      expect(chunk?.changedFiles).toEqual([row]);
    },
  );

  it('a game in a subdirectory of its git repo detects a changed manifest file, and ignores a same-named file outside it (#822)', async () => {
    const repoDir = join(dir, 'repo');
    const gameDir = join(repoDir, 'game');
    await fs.mkdir(join(gameDir, 'src'), { recursive: true });
    await fs.mkdir(join(repoDir, 'src'), { recursive: true });
    execSync('git init', { cwd: repoDir, stdio: 'ignore' });
    execSync('git config maintenance.auto false', { cwd: repoDir, stdio: 'ignore' });
    await fs.writeFile(join(gameDir, 'src', 'a.ts'), 'v1\n');
    await fs.writeFile(join(gameDir, 'src', 'b.ts'), 'v1\n');
    await fs.writeFile(join(repoDir, 'src', 'b.ts'), 'v1\n');
    execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
    execSync('git -c user.email=t@t -c user.name=t commit -m first', { cwd: repoDir, stdio: 'ignore' });
    const firstSha = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
    await fs.writeFile(join(gameDir, 'src', 'a.ts'), 'v2\n');
    await fs.writeFile(join(repoDir, 'src', 'b.ts'), 'v2\n');
    execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
    execSync('git -c user.email=t@t -c user.name=t commit -m second', { cwd: repoDir, stdio: 'ignore' });
    await makeChunk(gameDir, 'sub-chunk', {
      hash: firstSha,
      manifestRows: [
        { files: 'src/a.ts', status: 'NEW' },
        { files: 'src/b.ts', status: 'NEW' },
      ],
    });

    const result = await driftCheckCommand({ project: gameDir });

    const chunk = result.chunks.find((c) => c.chunk === 'sub-chunk');
    expect(chunk?.state).toBe('drifted');
    expect(chunk?.changedFiles).toEqual(['src/a.ts']);
  });

  it('a chunk with no recorded hash reports drift-unknown — never drifted, never clean', async () => {
    const { repoDir } = await twoCommitRepo();
    await makeChunk(repoDir, 'no-hash-chunk', {
      manifestRows: [{ files: 'kept.txt', status: 'NEW' }],
    });

    const result = await driftCheckCommand({ project: repoDir });

    const chunk = result.chunks.find((c) => c.chunk === 'no-hash-chunk');
    expect(chunk?.state).toBe('unknown');
    expect(result.findings.some((f) => f.kind === 'drift-unknown' && f.chunk === 'no-hash-chunk')).toBe(true);
  });

  it('a manifest file deleted from disk is reported as drift (decision 12)', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'del-chunk', {
      hash: firstSha,
      manifestRows: [{ files: 'deleted.txt', status: 'NEW' }],
    });

    const result = await driftCheckCommand({ project: repoDir });

    const chunk = result.chunks.find((c) => c.chunk === 'del-chunk');
    expect(chunk?.state).toBe('drifted');
    expect(chunk?.missingFiles).toContain('deleted.txt');

    const finding = result.findings.find((f) => f.kind === 'chunk-code-drifted' && f.chunk === 'del-chunk');
    expect(finding?.detail).toContain('deleted.txt');
  });

  it('names a manifest file it cannot look at rather than reporting it deleted (#1174)', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'loop-chunk', { hash: firstSha, manifestRows: [{ files: 'loop.txt', status: 'NEW' }] });
    await fs.symlink('loop.txt', join(repoDir, 'loop.txt'));
    await expect(driftCheckCommand({ project: repoDir })).rejects.toThrow(`Could not read ${join(repoDir, 'loop.txt')} (ELOOP)`);
  });

  it('names a CHUNK.md it cannot read rather than passing over the chunk (#1174)', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'odd', { hash: firstSha });
    const chunkMd = join(repoDir, DESIGN_DIR, 'chunks', 'odd', 'CHUNK.md');
    await fs.rm(chunkMd);
    await fs.mkdir(chunkMd);
    await expect(driftCheckCommand({ project: repoDir })).rejects.toThrow(`Could not read ${chunkMd} (EISDIR)`);
  });

  it('a hash git cannot resolve as an ancestor of HEAD reports drift-unknown rather than failing the whole run', async () => {
    const { repoDir } = await twoCommitRepo();
    await makeChunk(repoDir, 'bad-hash-chunk', {
      hash: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      manifestRows: [{ files: 'kept.txt', status: 'NEW' }],
    });
    await makeChunk(repoDir, 'ok-chunk', {
      manifestRows: [{ files: 'kept.txt', status: 'NEW' }],
    });

    const result = await driftCheckCommand({ project: repoDir });

    const chunk = result.chunks.find((c) => c.chunk === 'bad-hash-chunk');
    expect(chunk?.state).toBe('unknown');
    expect(result.chunks.some((c) => c.chunk === 'ok-chunk')).toBe(true);
  });

  it('a not-table-shaped manifest reports manifest-file-missing and drift state unknown, never clean', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'prose-chunk', {
      hash: firstSha,
      manifestProse: 'Just some prose, no table here.',
    });

    const result = await driftCheckCommand({ project: repoDir });

    const chunk = result.chunks.find((c) => c.chunk === 'prose-chunk');
    expect(chunk?.state).toBe('unknown');
    expect(chunk?.state).not.toBe('clean');
    expect(result.findings.some((f) => f.kind === 'manifest-file-missing' && f.chunk === 'prose-chunk')).toBe(true);
  });

  it('a legitimately empty manifest table with a valid hash reports clean', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'empty-chunk', { hash: firstSha, manifestRows: [] });

    const result = await driftCheckCommand({ project: repoDir });

    const chunk = result.chunks.find((c) => c.chunk === 'empty-chunk');
    expect(chunk?.state).toBe('clean');
  });

  it('a manifest row with zero path tokens reports manifest-file-missing naming the row', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'pathless-chunk', {
      hash: firstSha,
      manifestProse: ['| File | Status |', '|---|---|', '| (no path here) | NEW |'].join('\n'),
    });

    const result = await driftCheckCommand({ project: repoDir });

    expect(
      result.findings.some(
        (f) => f.kind === 'manifest-file-missing' && f.chunk === 'pathless-chunk' && f.subject.includes('row'),
      ),
    ).toBe(true);
  });

  it('a manifest path that escapes the project root is reported manifest-file-missing and is never stat-ed', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'escape-chunk', {
      hash: firstSha,
      manifestRows: [{ files: '../../../etc/evil.txt', status: 'NEW' }],
    });

    const result = await driftCheckCommand({ project: repoDir });

    const chunk = result.chunks.find((c) => c.chunk === 'escape-chunk');
    expect(chunk?.missingFiles).not.toContain('../../../etc/evil.txt');
    expect(chunk?.changedFiles).not.toContain('../../../etc/evil.txt');
    expect(
      result.findings.some(
        (f) => f.kind === 'manifest-file-missing' && f.chunk === 'escape-chunk' && f.detail.includes('escapes'),
      ),
    ).toBe(true);
  });

  it('findings exit 0; process.exitCode is never set by this module', async () => {
    const { repoDir } = await twoCommitRepo();
    await makeChunk(repoDir, 'no-hash-chunk', { manifestRows: [{ files: 'kept.txt', status: 'NEW' }] });

    const before = process.exitCode;
    await driftCheckCommand({ project: repoDir });
    expect(process.exitCode).toBe(before);
  });

  it('READ-ONLY: every file in the project has the same bytes before and after a run', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'horn', { hash: firstSha, manifestRows: [{ files: 'kept.txt', status: 'NEW' }] });
    // Git estimates loose objects from objects/17/ alone, so two there always start a background repack (#588).
    await plantTwoLooseObjectsUnder17(repoDir);
    execSync('git add -A', { cwd: repoDir, stdio: 'ignore' });
    execSync('git -c user.email=t@t -c user.name=t commit -m chunk', { cwd: repoDir, stdio: 'ignore' });

    const before = await snapshotProject(repoDir);
    await driftCheckCommand({ project: repoDir });
    const after = await snapshotProject(repoDir);

    expect(after).toEqual(before);
  });

  it('throws a one-line actionable error when there is no chunks/ directory', async () => {
    const { repoDir } = await twoCommitRepo();
    await expect(driftCheckCommand({ project: repoDir })).rejects.toThrow(/No design\/chunks\/ directory/);
  });

  it('caches the diff/ancestor check per distinct hash rather than once per chunk', async () => {
    const { repoDir, firstSha } = await twoCommitRepo();
    await makeChunk(repoDir, 'chunk-a', { hash: firstSha, manifestRows: [{ files: 'kept.txt', status: 'NEW' }] });
    await makeChunk(repoDir, 'chunk-b', { hash: firstSha, manifestRows: [{ files: 'kept.txt', status: 'NEW' }] });

    execFileMock.mockClear();
    await driftCheckCommand({ project: repoDir });

    const diffCalls = execFileMock.mock.calls.filter(
      (call) => call[0] === 'git' && Array.isArray(call[1]) && call[1].includes('diff'),
    );
    expect(diffCalls.length).toBe(1);
  });
});

describe('driftCheckCommand — --json / human report', () => {
  it('--json prints the JSON result and returns it', async () => {
    const { repoDir } = await twoCommitRepo();
    await makeChunk(repoDir, 'horn', { manifestRows: [{ files: 'kept.txt', status: 'NEW' }] });

    const result = await driftCheckCommand({ project: repoDir, json: true });

    expect(logSpy).toHaveBeenCalled();
    const printed = logSpy.mock.calls.map((c) => c[0]).join('\n');
    expect(() => JSON.parse(printed)).not.toThrow();
    expect(result.counts.unknown).toBe(1);
  });

  it('the human report (no --json) prints a clean/drifted/unknown count line', async () => {
    const { repoDir } = await twoCommitRepo();
    await makeChunk(repoDir, 'horn', { manifestRows: [{ files: 'kept.txt', status: 'NEW' }] });

    await driftCheckCommand({ project: repoDir });

    const printed = logSpy.mock.calls.map((c) => c[0]).join('\n');
    expect(printed).toMatch(/clean:\s*\d+\s+drifted:\s*\d+\s+unknown:\s*\d+/);
  });
});
