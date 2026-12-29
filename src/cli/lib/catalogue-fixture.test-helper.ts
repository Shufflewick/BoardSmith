import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { linkBoardsmith } from '../../testing/installed-modules.test-helper.js';
import { join } from 'node:path';
import { processesMentioning } from '../../testing/processes.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { commitAll, git, initRepo, writeFiles } from './verify-result.test-helper.js';
import type { CatalogueRun } from './catalogue-check.js';

const STUB_VALIDATE = `
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const tree = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'));
const fail = (why) => { console.error(why); process.exit(1); };
if (process.argv[2] !== 'validate') fail('expected validate, got ' + process.argv.slice(2).join(' '));
const loads = (dir) => realpathSync(join(dir, 'node_modules', '@boardsmith/engine'));
if (loads('.') !== tree) fail('the game loads BoardSmith from ' + loads('.'));
if (realpathSync('node_modules/.bin/boardsmith') !== join(tree, 'bin', 'boardsmith.js')) fail('.bin/boardsmith is not this tree');
if (!existsSync('node_modules/.bin/tool')) fail('.bin/tool is missing');
if (existsSync('SHIM') && !lstatSync('node_modules/.bin/tool.cmd').isFile()) fail('.bin/tool.cmd is not a file of its own');
const deps = existsSync('deps.txt') ? readFileSync('deps.txt', 'utf-8').split('\\n').filter(Boolean) : [];
for (const dep of deps) {
  const dir = join('node_modules', dep);
  if (existsSync(join(dir, 'WORKING_TREE_ONLY'))) fail(dep + ' is its working tree, not its main');
  if (existsSync(join(dir, 'BROKEN'))) fail(dep + ' BROKEN: ' + readFileSync(join(dir, 'BROKEN'), 'utf-8'));
  if (loads(dir) !== tree) fail(dep + ' loads BoardSmith from ' + loads(dir));
}
if (existsSync('BROKEN')) fail('BROKEN: ' + readFileSync('BROKEN', 'utf-8'));
if (existsSync('OUTPUT')) {
  // Not process.exit, which can cut off a large write to a pipe.
  process.stdout.write(readFileSync('OUTPUT', 'utf-8'));
  process.exitCode = 1;
} else if (existsSync('HANG')) {
  spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', join(tree, 'hanging-grandchild')], { stdio: 'ignore' });
  setInterval(() => {}, 1000);
} else if (existsSync('ORPHAN')) {
  // Exits once it has started a child it leaves running on its pipes, as a vitest stopped before its workers does.
  spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', join(tree, 'orphaned-grandchild')], { stdio: 'inherit' }).unref();
  console.log('valid');
} else console.log('valid');
`;

const STUB_VITEST = `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (process.argv[2] !== 'list') { console.error('expected list, got ' + process.argv.slice(2).join(' ')); process.exit(1); }
if (existsSync('TESTS_DO_NOT_LOAD')) { console.error(readFileSync('TESTS_DO_NOT_LOAD', 'utf-8')); process.exit(1); }
if (!existsSync('TESTS_UNLISTED')) writeFileSync(process.argv.find((a) => a.startsWith('--json=')).slice(7), '[]');
`;

export const FIXTURE_VITEST = '3.2.7';

export function lockfilePinning(version: string): string {
  return JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/vitest': { version } } });
}

export interface Fixture {
  tree: string;
  elsewhere: string;
  catalogue: string;
}

export function fixture(): Fixture {
  const made = tempTree('bs-catalogue-');
  const root = realpathSync(made);
  // Names no one of which starts another, so runningIn matches only what runs from the tree.
  const tree = join(root, 'Engine');
  const elsewhere = join(root, 'RootEngine');
  const catalogue = join(root, 'Games');
  for (const dir of [tree, elsewhere, catalogue]) mkdirSync(dir, { recursive: true });
  return { tree, elsewhere, catalogue };
}

export async function makeTree(dir: string): Promise<void> {
  await writeFiles(dir, {
    'package.json': JSON.stringify({ name: '@boardsmith/engine', version: '0.0.1', type: 'module' }),
    'bin/boardsmith.js': STUB_VALIDATE,
    '.gitignore': 'node_modules/\n',
  });
  initRepo(dir);
  commitAll(dir, 'tree');
}

export interface GameSpec {
  engine?: string;
  files?: Record<string, string>;
  links?: string[];
  installed?: boolean;
}

export async function makeGame(fx: Fixture, slug: string, spec: GameSpec = {}): Promise<string> {
  const dir = join(fx.catalogue, slug);
  const deps: Record<string, string> = { '@boardsmith/engine': spec.engine ?? 'file:../../BoardSmith' };
  for (const link of spec.links ?? []) deps[link] = `file:../${link}`;
  await writeFiles(dir, {
    'package.json': JSON.stringify({ name: slug, type: 'module', dependencies: deps }),
    'package-lock.json': lockfilePinning(FIXTURE_VITEST),
    '.gitignore': 'node_modules/\n.boardsmith/\n',
    ...(spec.links ? { 'deps.txt': spec.links.join('\n') } : {}),
    ...spec.files,
  });
  if (spec.installed !== false) {
    const modules = join(dir, 'node_modules');
    await writeFiles(modules, {
      '.package-lock.json': JSON.stringify({ name: slug, packages: {} }),
      'tool/package.json': JSON.stringify({ name: 'tool', bin: 'run.js' }),
      'tool/run.js': '',
      'vitest/package.json': JSON.stringify({ name: 'vitest', version: FIXTURE_VITEST, type: 'module', bin: 'vitest.mjs' }),
      'vitest/vitest.mjs': STUB_VITEST,
      '.vite/deps/cache.json': '{}',
    });
    linkBoardsmith(modules, fx.elsewhere);
    mkdirSync(join(modules, '.bin'), { recursive: true });
    symlinkSync('../@boardsmith/engine/bin/boardsmith.js', join(modules, '.bin', 'boardsmith'));
    symlinkSync('../tool/run.js', join(modules, '.bin', 'tool'));
    chmodSync(join(modules, 'vitest', 'vitest.mjs'), 0o755);
    symlinkSync('../vitest/vitest.mjs', join(modules, '.bin', 'vitest'));
    for (const link of spec.links ?? []) symlinkSync(`../../${link}`, join(modules, link));
  }
  initRepo(dir);
  commitAll(dir, `${slug} main`);
  return dir;
}

export function checkoutState(dir: string): string {
  const modules = join(dir, 'node_modules');
  return JSON.stringify([
    git(dir, 'status', '--porcelain', '--ignored'),
    git(dir, 'worktree', 'list', '--porcelain'),
    git(dir, 'rev-parse', 'HEAD'),
    existsSync(modules) ? readdirSync(modules).sort() : [],
  ]);
}

export function statusOf(run: CatalogueRun): Record<string, string> {
  return Object.fromEntries(run.results.map((r) => [r.slug, r.status]));
}

export function runningIn(fx: Fixture): string[] {
  return processesMentioning(`${fx.tree}/`).map((entry) => String(entry.pid));
}

export function workFolders(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith('boardsmith-catalogue-'));
}
