// The tree is the one passed in, never ~/BoardSmith by path: a merge validates its detached candidate in the root checkout.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, promises as fs, realpathSync } from 'node:fs';
import { cpus, homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitOutput as git, gitSucceeds } from './git-output.js';
import { sha256Hex } from './hash.js';
import { PACKAGE_NAME } from './project-paths.js';
import { uncommittedContentHash } from './execution-context.js';
import { withDirRemovedAfter } from './command-build-dir.js';
import { killTreeWindows } from './process-tree.js';
import { groupLeader, killGroup } from './started-processes.js';
import { readIfExists, readIfExistsSync } from './read-if-exists.js';
import { atomicWriteFile } from './atomic-write-file.js';
import { collectOutput } from './child-output.js';
import { toolCommand } from './run-tool.js';
import { SIM_MODE } from '../../vite-config/test-files.js';

export const DEFAULT_CATALOGUE_ROOT = join(homedir(), 'BoardSmithGames');

export const CATALOGUE_CLONE_COMMAND = 'bash ~/ShufflewickPub/scripts/clone-game-catalogue.sh';

const CACHE_FORMAT = 2;

const MAX_STORED_PASSES = 5_000;

interface CatalogueRepo {
  slug: string;
  dir: string;
  ref: string;
  commit: string;
}

export interface CatalogueGameResult {
  slug: string;
  dir: string;
  ref: string;
  commit: string;
  status: 'passed' | 'cached' | 'failed';
  output?: string;
}

export interface CatalogueRun {
  results: CatalogueGameResult[];
  notChecked: { slug: string; reason: string }[];
  paired: Omit<CatalogueGameResult, 'status' | 'output'>[];
}

export interface CatalogueOptions {
  tree: string;
  catalogueRoot: string;
  skip?: Record<string, string>;
  timeLimitMs?: number;
  workRoot?: string;
}

// A game validates in 10 to 40 seconds on a busy machine, so only a validate that will never finish reaches this.
export const DEFAULT_GAME_TIME_LIMIT_MS = 5 * 60_000;

function catalogueMissing(root: string, problem: string): Error {
  return new Error(
    `${problem}, so no catalogue game can be checked against this BoardSmith tree.\n`
      + `Clone the catalogue with: ${CATALOGUE_CLONE_COMMAND}\n`
      + `(it needs the gh CLI, signed in). A catalogue somewhere else: boardsmith catalogue --catalogue <folder>. Looked in: ${root}`,
  );
}

function linksToCheckout(spec: string): boolean {
  return /^(file|link):/.test(spec) && !/\.(tgz|tar\.gz|tar)$/.test(spec);
}

async function whyNotLinked(repo: CatalogueRepo): Promise<string | undefined> {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(await git(repo.dir, ['show', `${repo.commit}:package.json`]));
  } catch {
    return `${repo.ref} has no readable package.json`;
  }
  const spec = pkg.dependencies?.[PACKAGE_NAME] ?? pkg.devDependencies?.[PACKAGE_NAME];
  if (spec === undefined) return `does not depend on ${PACKAGE_NAME}`;
  return linksToCheckout(spec) ? undefined : `pins its own ${PACKAGE_NAME} (${spec})`;
}

async function readFolder(slug: string, dir: string, paired: string | undefined): Promise<{ repo?: CatalogueRepo; notChecked?: string }> {
  if (!existsSync(join(dir, '.git'))) return { notChecked: 'not a git repository' };
  if (!(await gitSucceeds(dir, ['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}']))) return { notChecked: 'has no main branch' };
  const onPaired = paired !== undefined && (await gitSucceeds(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${paired}^{commit}`]));
  const ref = onPaired ? paired : 'main';
  const repo = { slug, dir, ref, commit: (await git(dir, ['rev-parse', `refs/heads/${ref}^{commit}`])).trim() };
  return { repo, notChecked: await whyNotLinked(repo) };
}

async function readCatalogue(root: string, paired: string | undefined): Promise<{ repos: CatalogueRepo[]; games: CatalogueRepo[]; notChecked: CatalogueRun['notChecked'] }> {
  if (!existsSync(root)) throw catalogueMissing(root, `There is no catalogue folder at ${root}`);
  const repos: CatalogueRepo[] = [];
  const games: CatalogueRepo[] = [];
  const notChecked: CatalogueRun['notChecked'] = [];
  for (const slug of (await fs.readdir(root)).sort()) {
    // stat, not the directory entry: a game the catalogue holds as a link to a checkout is a game too.
    if (!(await readIfExists(join(root, slug), fs.stat))?.isDirectory()) continue;
    const folder = await readFolder(slug, realpathSync(join(root, slug)), paired);
    if (folder.repo !== undefined) repos.push(folder.repo);
    if (folder.notChecked !== undefined) notChecked.push({ slug, reason: folder.notChecked });
    else if (folder.repo !== undefined) games.push(folder.repo);
  }
  if (games.length === 0) throw catalogueMissing(root, `The catalogue at ${root} holds no game whose main or paired branch links ${PACKAGE_NAME} to a checkout`);
  return { repos, games, notChecked };
}

async function packageNames(modules: string): Promise<string[]> {
  const names: string[] = [];
  for (const entry of await fs.readdir(modules, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && entry.name.startsWith('@')) {
      for (const scoped of await fs.readdir(join(modules, entry.name))) names.push(`${entry.name}/${scoped}`);
    } else names.push(entry.name);
  }
  return names.sort();
}

async function installRecord(dir: string): Promise<string> {
  const record = await readIfExists(join(dir, 'node_modules', '.package-lock.json'), fs.readFile);
  return record === undefined ? 'absent' : sha256Hex(record);
}

// Only vitest is compared: a whole lockfile differs by platform, and a stale vitest fails looking like a broken game (#1795).
async function installMismatch(game: CatalogueRepo): Promise<string | undefined> {
  const at = `${game.slug} at ${game.ref} (${game.commit.slice(0, 8)})`;
  const locked = await lockedVitest(game);
  if (locked === undefined) return `${at} pins no vitest in its package-lock.json, and the check runs the game's own vitest.`;
  const modules = join(game.dir, 'node_modules');
  const installed = await installedVersion(join(modules, 'vitest', 'package.json'));
  if (installed === 'unreadable') return `${at}: ${join(modules, 'vitest', 'package.json')} is not valid JSON.`;
  if (installed !== locked) return `${at} pins vitest ${locked} in its package-lock.json, but ${modules} holds ${installed === undefined ? 'no vitest' : `vitest ${installed}`}.`;
  return undefined;
}

async function lockedVitest(game: CatalogueRepo): Promise<string | undefined> {
  try {
    const lock = JSON.parse(await git(game.dir, ['show', `${game.commit}:package-lock.json`])) as { packages?: Record<string, { version?: string }> };
    return lock.packages?.['node_modules/vitest']?.version;
  } catch {
    return undefined;
  }
}

async function installedVersion(path: string): Promise<string | undefined> {
  const text = await readIfExists(path, (p) => fs.readFile(p, 'utf-8'));
  try {
    return text === undefined ? undefined : (JSON.parse(text) as { version?: string }).version;
  } catch {
    return 'unreadable';
  }
}

async function requireLockedInstalls(games: CatalogueRepo[]): Promise<void> {
  const mismatches = (await Promise.all(games.map(installMismatch))).filter((m) => m !== undefined);
  if (mismatches.length === 0) return;
  throw new Error(
    `No game was checked: these installs do not match the commit the check reads, so their tests would run on the wrong vitest.\n`
      + `${mismatches.map((m) => `  ${m}`).join('\n')}\n`
      + 'Run npm ci in each game\'s checkout with the branch named above checked out (save any uncommitted work there first), '
      + 'or leave a game out with --skip \'<game>=<reason>\', then run boardsmith catalogue again.',
  );
}

async function catalogueLinks(repo: CatalogueRepo, byDir: Map<string, CatalogueRepo>): Promise<Map<string, CatalogueRepo>> {
  const modules = join(repo.dir, 'node_modules');
  const links = new Map<string, CatalogueRepo>();
  if (!existsSync(modules)) return links;
  for (const name of await packageNames(modules)) {
    if (name === PACKAGE_NAME) continue;
    // realpathSync, as the catalogue's own keys are made: fs.realpath can spell a folder's case differently.
    const target = readIfExistsSync(join(modules, name), (p) => realpathSync(p));
    const linked = target === undefined ? undefined : byDir.get(target);
    if (linked !== undefined) links.set(name, linked);
  }
  return links;
}

async function linkClosure(repo: CatalogueRepo, linksOf: (r: CatalogueRepo) => Promise<Map<string, CatalogueRepo>>): Promise<CatalogueRepo[]> {
  const seen = new Map<string, CatalogueRepo>([[repo.slug, repo]]);
  const queue = [repo];
  while (queue.length > 0) {
    for (const next of (await linksOf(queue.shift() as CatalogueRepo)).values()) {
      if (!seen.has(next.slug)) {
        seen.set(next.slug, next);
        queue.push(next);
      }
    }
  }
  const [first, ...rest] = [...seen.values()];
  return [first, ...rest.sort((a, b) => (a.slug < b.slug ? -1 : 1))];
}

async function treeIdentity(tree: string): Promise<string> {
  const [gitTree, uncommitted, installed] = await Promise.all([
    git(tree, ['rev-parse', 'HEAD^{tree}']).then((t) => t.trim()),
    uncommittedContentHash(tree),
    installRecord(tree),
  ]);
  return JSON.stringify([gitTree, uncommitted, installed]);
}

async function requireBoardsmithTree(tree: string): Promise<string> {
  const real = realpathSync(tree);
  let top = '';
  try {
    top = realpathSync((await git(real, ['rev-parse', '--show-toplevel'])).trim());
  } catch {
    // Not a git checkout; refused below.
  }
  const text = await readIfExists(join(real, 'package.json'), (p) => fs.readFile(p, 'utf-8'));
  let name: unknown;
  try {
    name = text === undefined ? undefined : (JSON.parse(text) as { name?: unknown }).name;
  } catch {
    // Not JSON: refused below, as a tree with no package.json is.
  }
  if (top !== real || name !== PACKAGE_NAME) {
    throw new Error(`${tree} is not a BoardSmith checkout. Run boardsmith catalogue from the top of a BoardSmith git checkout.`);
  }
  return real;
}

async function pairedBranch(tree: string): Promise<string | undefined> {
  let branches: string[] = [];
  if (await gitSucceeds(tree, ['symbolic-ref', '-q', 'HEAD'])) branches = [(await git(tree, ['symbolic-ref', '--short', 'HEAD'])).trim()];
  else if (await gitSucceeds(tree, ['rev-parse', '--verify', '--quiet', 'HEAD^2'])) {
    branches = (await git(tree, ['for-each-ref', '--points-at', 'HEAD^2', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean);
  }
  return branches.length === 1 && branches[0] !== 'main' ? branches[0] : undefined;
}

export async function catalogueCachePath(tree: string): Promise<string> {
  const common = (await git(tree, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
  return join(realpathSync(common), 'boardsmith', 'verify', 'catalogue.json');
}

async function readPasses(path: string): Promise<string[]> {
  try {
    const file = JSON.parse(await fs.readFile(path, 'utf-8')) as { format?: number; passes?: unknown };
    if (file.format !== CACHE_FORMAT || !Array.isArray(file.passes)) return [];
    return file.passes.filter((p): p is string => typeof p === 'string');
  } catch {
    return [];
  }
}

async function savePasses(path: string, passed: string[]): Promise<void> {
  if (passed.length === 0) return;
  // Read again: another checkout may have saved since this run read the file.
  const onFile = await readPasses(path);
  const passes = [...new Set([...passed, ...onFile])].slice(0, MAX_STORED_PASSES);
  await fs.mkdir(dirname(path), { recursive: true });
  await atomicWriteFile(path, `${JSON.stringify({ format: CACHE_FORMAT, passes })}\n`);
}

const isWindows = process.platform === 'win32';

// Each child runs in its own process group, killed whole, so nothing it started (vitest workers, vue-tsc) outlives the run (#1657).
class Children {
  private readonly live = new Set<ChildProcess>();

  run(script: string, args: string[], cwd: string, timeLimitMs = Infinity): Promise<{ code: number; output: string; timedOut: boolean }> {
    return new Promise((resolve) => {
      // Not detached on Windows, where that would take the tree out of the libuv job object that ends it with this run.
      const child = spawn(process.execPath, [groupLeader(), script, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: !isWindows, windowsHide: true });
      this.live.add(child);
      const output = collectOutput(child);
      let timedOut = false;
      const timer = Number.isFinite(timeLimitMs)
        ? setTimeout(() => {
            timedOut = true;
            void this.end(child);
          }, timeLimitMs)
        : undefined;
      const settle = (code: number, extra = '') => {
        clearTimeout(timer);
        this.live.delete(child);
        resolve({ code, output: `${output()}${extra}`, timedOut });
      };
      // On exit, not close: a process the script left running holds its pipes open and would go on using the machine (#1657).
      let reaped: Promise<string> = Promise.resolve('');
      child.on('exit', () => (reaped = killGroup(child).then(() => '', (error: Error) => `${error.message}\n`)));
      child.on('error', (error) => settle(1, `${error.message}\n`));
      child.on('close', async (code) => {
        const failed = await reaped;
        settle(failed ? 1 : (code ?? 1), failed);
      });
    });
  }

  async endAll(): Promise<void> {
    await Promise.all([...this.live].map((child) => (isWindows ? this.end(child) : killGroup(child))));
  }

  private async end(child: ChildProcess): Promise<void> {
    if (child.pid === undefined) return;
    if (isWindows) {
      // Once it has exited its pid may name another process; its own tree went with it.
      if (child.exitCode === null && child.signalCode === null) await killTreeWindows(child.pid);
      return;
    }
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The group has already exited.
    }
  }
}

// A clone, not an archive: a game's test may read its own checkout when it loads, as WindupWarfare's does with git ls-files (#1498).
async function exportCommit(repo: CatalogueRepo, dest: string): Promise<void> {
  await git(dest, ['clone', '--quiet', '--shared', '--no-checkout', repo.dir, '.']);
  await git(dest, ['checkout', '--quiet', '--detach', repo.commit]);
}

async function linkInstall(repo: CatalogueRepo, dest: string, tree: string, links: Map<string, CatalogueRepo>): Promise<void> {
  const shared = join(repo.dir, 'node_modules');
  if (!existsSync(shared)) {
    throw new Error(`${repo.dir} has no node_modules, so it cannot be checked. Install its dependencies: cd ${repo.dir} && npm install`);
  }
  const modules = join(dest, 'node_modules');
  await fs.mkdir(modules, { recursive: true });
  for (const name of await packageNames(shared)) {
    const target = name === PACKAGE_NAME ? tree : links.has(name) ? join(dirname(dest), (links.get(name) as CatalogueRepo).slug) : join(shared, name);
    await fs.mkdir(dirname(join(modules, name)), { recursive: true });
    await fs.symlink(target, join(modules, name));
  }
  const bin = join(shared, '.bin');
  // npm writes symlinks here, or plain shim files on Windows; both name their package relative to this folder.
  if (existsSync(bin)) await fs.cp(bin, join(modules, '.bin'), { recursive: true, verbatimSymlinks: true });
}

async function pooled<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const named = ({ slug, dir, ref, commit }: CatalogueRepo) => ({ slug, dir, ref, commit });

function applySkips(
  games: CatalogueRepo[],
  notChecked: CatalogueRun['notChecked'],
  skip: Record<string, string>,
): { games: CatalogueRepo[]; notChecked: CatalogueRun['notChecked'] } {
  for (const slug of Object.keys(skip)) {
    if (!games.some((g) => g.slug === slug)) {
      throw new Error(
        `--skip names ${slug}, which is not a game this catalogue checks (${games.map((g) => g.slug).join(', ')}). `
          + 'Remove that skip from the command.',
      );
    }
  }
  return {
    games: games.filter((g) => skip[g.slug] === undefined),
    notChecked: [...notChecked, ...Object.entries(skip).map(([slug, reason]) => ({ slug, reason: `skipped: ${reason}` }))],
  };
}

function describeLimit(ms: number): string {
  return ms < 120_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} minutes`;
}

async function checkGame(slug: string, tree: string, dir: string, children: Children, timeLimitMs: number): Promise<string | undefined> {
  const stopped = (name: string) => `\n${slug} did not finish ${name} within ${describeLimit(timeLimitMs)}, so it was stopped. `
    + 'Each step takes well under a minute; find what never ends, or skip the game with --skip and an issue.\n';
  const collect = async (mode: string[], listed: string): Promise<string | undefined> => {
    const name = ['vitest list', ...mode].join(' ');
    // Vitest 5 parses test files without running them by default, which would pass a file that no longer loads.
    const args = ['list', '--no-staticParse', ...mode, '--passWithNoTests', `--json=${listed}`];
    // The package's own script, the vitest checked above: node_modules/.bin/vitest is a shell script on Windows.
    const [vitest] = toolCommand('vitest', [], dir).commandArgs;
    const run = await children.run(vitest, args, dir, timeLimitMs);
    // vitest can exit 0 after an error outside any test file, and then it writes no list.
    if (!run.timedOut && run.code === 0 && existsSync(listed)) return undefined;
    return `${slug}'s test files do not load against this tree (${name} loads each one and runs none):\n${run.output}${run.timedOut ? stopped(name) : ''}`;
  };
  const [validate, ...collected] = await Promise.all([
    children.run(join(tree, 'bin', 'boardsmith.js'), ['validate'], dir, timeLimitMs),
    collect([], `${dir}.tests.json`),
    collect(['--mode', SIM_MODE], `${dir}.sims.json`),
  ]);
  if (validate.timedOut) return `${validate.output}${stopped('boardsmith validate')}`;
  if (validate.code !== 0) return validate.output;
  return collected.find((failure) => failure !== undefined);
}

async function runGames(
  games: CatalogueRepo[],
  tree: string,
  linksOf: (r: CatalogueRepo) => Promise<Map<string, CatalogueRepo>>,
  options: CatalogueOptions,
): Promise<Map<string, CatalogueGameResult>> {
  const ran = new Map<string, CatalogueGameResult>();
  const children = new Children();
  const timeLimitMs = options.timeLimitMs ?? DEFAULT_GAME_TIME_LIMIT_MS;
  const work = realpathSync(mkdtempSync(join(options.workRoot ?? tmpdir(), 'boardsmith-catalogue-')));
  await withDirRemovedAfter(work, async () => {
    const exports = new Map<string, Promise<string>>();
    const exported = (r: CatalogueRepo): Promise<string> => {
      if (!exports.has(r.slug)) {
        exports.set(r.slug, (async () => {
          const dest = join(work, r.slug);
          await fs.mkdir(dest);
          await exportCommit(r, dest);
          await linkInstall(r, dest, tree, await linksOf(r));
          return dest;
        })());
      }
      return exports.get(r.slug) as Promise<string>;
    };
    await pooled(games, Math.max(1, Math.min(4, Math.floor(cpus().length / 2))), async (game) => {
      let dir: string;
      try {
        // Settled, not all: a failed export must not let the work folder be removed under one still being written (#1801).
        const exporting = (await linkClosure(game, linksOf)).map(exported);
        await Promise.allSettled(exporting);
        [dir] = await Promise.all(exporting);
      } catch (error) {
        ran.set(game.slug, { ...named(game), status: 'failed', output: error instanceof Error ? error.message : String(error) });
        return;
      }
      const failed = await checkGame(game.slug, tree, dir, children, timeLimitMs);
      ran.set(game.slug, failed === undefined ? { ...named(game), status: 'passed' } : { ...named(game), status: 'failed', output: failed });
    });
  }, () => children.endAll());
  return ran;
}

export async function checkCatalogue(options: CatalogueOptions): Promise<CatalogueRun> {
  const tree = await requireBoardsmithTree(options.tree);
  const catalogue = await readCatalogue(options.catalogueRoot, await pairedBranch(tree));
  const { repos } = catalogue;
  const { games, notChecked } = applySkips(catalogue.games, catalogue.notChecked, options.skip ?? {});
  await requireLockedInstalls(games);
  const byDir = new Map(repos.map((r) => [r.dir, r]));
  const linkCache = new Map<string, Promise<Map<string, CatalogueRepo>>>();
  const linksOf = (r: CatalogueRepo) => {
    if (!linkCache.has(r.slug)) linkCache.set(r.slug, catalogueLinks(r, byDir));
    return linkCache.get(r.slug) as Promise<Map<string, CatalogueRepo>>;
  };

  const cachePath = await catalogueCachePath(tree);
  const [stored, treeId] = await Promise.all([readPasses(cachePath).then((p) => new Set(p)), treeIdentity(tree)]);
  const keyOf = async (game: CatalogueRepo): Promise<string> => {
    const closure = await linkClosure(game, linksOf);
    const closureRecords = await Promise.all(closure.map(async (r) => [r.slug, r.commit, await installRecord(r.dir)]));
    return sha256Hex(JSON.stringify([CACHE_FORMAT, process.version, treeId, closureRecords]));
  };
  const keys = await Promise.all(games.map(keyOf));
  const toRun = games.filter((_, i) => !stored.has(keys[i]));

  const ran = toRun.length === 0 ? new Map<string, CatalogueGameResult>() : await runGames(toRun, tree, linksOf, options);
  const results = games.map((game): CatalogueGameResult => ran.get(game.slug) ?? { ...named(game), status: 'cached' });
  await savePasses(cachePath, keys.filter((_, i) => results[i].status !== 'failed'));
  return { results, notChecked, paired: repos.filter((r) => r.ref !== 'main').map(named) };
}
