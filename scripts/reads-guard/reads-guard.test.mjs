import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempTree } from '../../src/testing/temp-tree.test-helper.ts';

const PROJECT_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const GUARD_DIR = join(PROJECT_ROOT, 'scripts', 'reads-guard');

function runGuardedVitest(files, runs = [{ args: [], env: {} }], root = tempTree('bs-reads-guard-')) {
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, '.gitignore'), 'node_modules\nout/\n');
  writeFileSync(join(root, 'package.json'), '{ "private": true }\n');
  writeFileSync(join(root, 'data', 'a.txt'), 'a\n');
  writeFileSync(join(root, 'data', 'b.txt'), 'b\n');
  symlinkSync(join(PROJECT_ROOT, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(
    join(root, 'vitest.config.mjs'),
    `export default { test: { include: ['*.test.mjs'], ` +
      `globalSetup: [${JSON.stringify(join(GUARD_DIR, 'global-setup.mjs'))}], ` +
      `setupFiles: [${JSON.stringify(join(GUARD_DIR, 'record-reads.mjs'))}] } };\n`,
  );
  for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body.join('\n'));
  execFileSync('git', ['add', '.'], { cwd: root });
  const run = runs
    .map(({ args, env }) =>
      spawnSync(process.execPath, [join(PROJECT_ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: '1', ...env },
      }),
    )
    .at(-1);
  return { status: run.status, output: run.stdout + run.stderr };
}

const WALKS_DATA = [
  "import { it, expect } from 'vitest';",
  "import { readdirSync, readFileSync } from 'node:fs';",
  "import { readFile } from 'node:fs/promises';",
  "import { join } from 'node:path';",
  "const dir = join(process.cwd(), 'data');",
  "const [first, second] = readdirSync(dir);",
  "const text = readFileSync(join(dir, first), 'utf8');",
  "it('reads what it found', async () => expect(text + await readFile(join(dir, second), 'utf8')).toBe('a\\nb\\n'));",
];

describe('the reads guard in a real vitest run', () => {
  it('fails a run whose test reads repository files it found by walking a folder, naming each read', () => {
    const run = runGuardedVitest({ 'walks.test.mjs': WALKS_DATA });

    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain('walks.test.mjs reads 2 files it does not link: data/a.txt, data/b.txt');
    expect(run.output).toContain('import.meta.glob');
  }, 120_000);

  it.each([
    ['has a space', 'bs reads guard '],
    ['has parentheses', 'bs-reads-guard-(copy)-'],
  ])('names each read when the checkout path %s (#2131)', (_, prefix) => {
    const run = runGuardedVitest({ 'walks.test.mjs': WALKS_DATA }, undefined, tempTree(prefix));

    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain('walks.test.mjs reads 2 files it does not link: data/a.txt, data/b.txt');
  }, 120_000);

  it.runIf(process.platform === 'win32')('names each read when vitest starts from a lower-case drive letter (#2131)', () => {
    const lowerDrive = tempTree('bs-reads-guard-').replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
    const run = runGuardedVitest({ 'walks.test.mjs': WALKS_DATA }, undefined, lowerDrive);

    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain('walks.test.mjs reads 2 files it does not link: data/a.txt, data/b.txt');
  }, 120_000);

  it('passes the same run once the test links the folder it walks', () => {
    const run = runGuardedVitest({ 'walks.test.mjs': ["import.meta.glob('/data/*.txt');", ...WALKS_DATA] });

    expect(run.status, run.output).toBe(0);
  }, 120_000);

  it('judges the links the same under --lastFailed, which narrows the run (#2124)', () => {
    const failsOnce = "it('fails when told to', () => expect(process.env.READS_GUARD_FAIL).toBeUndefined());";
    const run = runGuardedVitest({ 'walks.test.mjs': ["import.meta.glob('/data/*.txt');", ...WALKS_DATA, failsOnce] }, [
      { args: [], env: { READS_GUARD_FAIL: '1' } },
      { args: ['--lastFailed'], env: {} },
    ]);

    expect(run.status, run.output).toBe(0);
  }, 120_000);

  it('counts a glob with a query as a link, as `--changed` follows it', () => {
    const run = runGuardedVitest({ 'walks.test.mjs': ["import.meta.glob('/data/*.txt', { query: '?raw' });", ...WALKS_DATA] });

    expect(run.status, run.output).toBe(0);
  }, 120_000);

  it('follows a link through a module the run never loaded, as `--changed` does', () => {
    const run = runGuardedVitest({
      'links.mjs': ["import.meta.glob('/data/*.txt');"],
      'walks.test.mjs': ["import.meta.glob('/links.mjs');", ...WALKS_DATA],
    });

    expect(run.status, run.output).toBe(0);
  }, 120_000);

  it('sees a read made through a spy the test put on fs', () => {
    const run = runGuardedVitest({
      'spied.test.mjs': [
        "import { it, expect, vi } from 'vitest';",
        "import fs from 'node:fs';",
        "vi.spyOn(fs, 'readFileSync');",
        "it('reads', () => expect(fs.readFileSync('data/a.txt', 'utf8')).toBe('a\\n'));",
      ],
    });

    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain('spied.test.mjs reads 1 file it does not link: data/a.txt');
  }, 120_000);

  it('sees a read made by outside code as many calls below the test as a stack trace holds (#2131)', () => {
    const run = runGuardedVitest({
      'deep.test.mjs': [
        "import { it, expect } from 'vitest';",
        "import { readFileSync } from 'node:fs';",
        "import { runInThisContext } from 'node:vm';",
        "const source = '(function deep(read, calls) { return calls > 1 ? deep(read, calls - 1) : read(\"data/a.txt\", \"utf8\"); })';",
        "const deep = runInThisContext(source, { filename: '/outside/deep.js' });",
        "it('reads', () => expect(deep(readFileSync, Error.stackTraceLimit - 1)).toBe('a\\n'));",
      ],
    });

    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain('deep.test.mjs reads 1 file it does not link: data/a.txt');
  }, 120_000);

  it('leaves a read working when its caller has a file URL that names no path, and leaves later stacks printed (#2131)', () => {
    const run = runGuardedVitest({
      'odd.test.mjs': [
        "import { it, expect } from 'vitest';",
        "import { readFileSync } from 'node:fs';",
        "import { runInThisContext } from 'node:vm';",
        "import.meta.glob('/data/*.txt');",
        "const read = runInThisContext('(function (read) { return read(\"data/a.txt\", \"utf8\"); })', { filename: 'file:///a%2Fb.js' });",
        "it('reads', () => expect(read(readFileSync)).toBe('a\\n'));",
        "it('prints a stack', () => {",
        "  readFileSync('data/b.txt');",
        "  expect(new Error('later').stack).toContain('Error: later');",
        '});',
      ],
    });

    expect(run.status, run.output).toBe(0);
  }, 120_000);

  it('names a test that links a file vite cannot parse, which `--changed` reruns for every change (#2124)', () => {
    const run = runGuardedVitest({
      'data/commented.json': ['{ // vite cannot parse this', '}'],
      'links.test.mjs': [
        "import { it, expect } from 'vitest';",
        "import { readFileSync } from 'node:fs';",
        "import.meta.glob('/data/commented.json');",
        "it('reads', () => expect(readFileSync('data/commented.json', 'utf8')).toContain('vite'));",
      ],
    });

    expect(run.status, run.output).not.toBe(0);
    expect(run.output).toContain('links.test.mjs links a file vite cannot load');
    expect(run.output).toContain("query: '?raw'");
  }, 120_000);

  it('passes the same test once its glob reads the file as text', () => {
    const run = runGuardedVitest({
      'data/commented.json': ['{ // vite cannot parse this', '}'],
      'links.test.mjs': [
        "import { it, expect } from 'vitest';",
        "import { readFileSync } from 'node:fs';",
        "import.meta.glob('/data/commented.json', { query: '?raw' });",
        "it('reads', () => expect(readFileSync('data/commented.json', 'utf8')).toContain('vite'));",
      ],
    });

    expect(run.status, run.output).toBe(0);
  }, 120_000);

  it('leaves out reads of ignored and outside files, of its own file and of files whose change reruns every test, and by the code under test', () => {
    const run = runGuardedVitest({
      'reader.mjs': [
        "import { readFileSync } from 'node:fs';",
        "export const readData = () => readFileSync('data/a.txt', 'utf8');",
      ],
      'others.test.mjs': [
        "import { it, expect } from 'vitest';",
        "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
        "import { readData } from './reader.mjs';",
        "it('reads', () => {",
        "  mkdirSync('out', { recursive: true });",
        "  writeFileSync('out/x.txt', 'x');",
        `  const outside = readFileSync(${JSON.stringify(join(PROJECT_ROOT, 'package.json'))}, 'utf8');`,
        "  expect(readFileSync('out/x.txt', 'utf8') + readData()).toBe('xa\\n');",
        "  expect(outside).toContain('boardsmith');",
        "  expect(readFileSync('package.json', 'utf8')).toContain('private');",
        "  expect(readFileSync('others.test.mjs', 'utf8')).toContain('reads');",
        '});',
      ],
    });

    expect(run.status, run.output).toBe(0);
  }, 120_000);
});
