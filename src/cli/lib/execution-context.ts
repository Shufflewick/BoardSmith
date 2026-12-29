// boardsmith verify captures this at start and refuses its result if it changed, since later checks ran against different code (#932).
import { createHash } from 'node:crypto';
import { sha256Hex } from './hash.js';
import { promises as fs } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isSameOrInside } from './path-inside.js';
import { boardsmithPackageRoot } from './boardsmith-version.js';
import { INSTALLED_BOARDSMITH_DIR } from './project-paths.js';
import { gitNames, gitOutput as git } from './git-output.js';
import { readIfExists } from './read-if-exists.js';

function ancestors(dir: string): string[] {
  const dirs = [dir];
  for (let parent = dirname(dir); parent !== dirs[dirs.length - 1]; parent = dirname(parent)) dirs.push(parent);
  return dirs;
}

async function gameBoardsmithRoot(projectDir: string): Promise<string | undefined> {
  for (const dir of ancestors(await fs.realpath(projectDir))) {
    const candidate = join(dir, INSTALLED_BOARDSMITH_DIR);
    if ((await readIfExists(join(candidate, 'package.json'), fs.readFile)) !== undefined) return fs.realpath(candidate);
  }
  return undefined;
}

async function checkoutRevision(root: string): Promise<string | undefined> {
  let top: string;
  try {
    top = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    return undefined;
  }
  const [realTop, realRoot] = await Promise.all([fs.realpath(top), fs.realpath(root)]);
  if (realTop !== realRoot) return undefined;

  const commit = (await git(root, ['rev-parse', 'HEAD'])).trim();
  return `${commit} ${await uncommittedContentHash(root)}`;
}

export async function uncommittedContentHash(root: string): Promise<string> {
  const hash = createHash('sha256');
  hash.update(await git(root, ['diff', '--binary', '--no-ext-diff', 'HEAD', '--']));
  const untracked = (await gitNames(root, ['ls-files', '--others', '--exclude-standard'])).sort();
  for (const path of untracked) {
    hash.update(`\0${path}\0`);
    try {
      hash.update(await fs.readFile(join(root, path)));
    } catch (error) {
      throw new Error(`could not read untracked ${path} in ${root}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return hash.digest('hex');
}

async function ignoredByGit(root: string, paths: readonly string[]): Promise<Set<string>> {
  try {
    return new Set((await git(root, ['check-ignore', '--', ...paths])).split('\n').filter(Boolean));
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return new Set();
    throw error;
  }
}

function entryTargets(value: unknown, into: string[] = []): string[] {
  if (typeof value === 'string') into.push(value);
  else if (Array.isArray(value)) for (const item of value) entryTargets(item, into);
  else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) entryTargets(item, into);
  return into;
}

function entryScope(root: string, target: string): { parts: string[]; star: boolean } {
  const star = target.indexOf('*');
  const fixed = star === -1 ? target : target.slice(0, star);
  const scope = relative(root, join(root, star === -1 || fixed.endsWith('/') ? fixed : dirname(fixed)));
  if (scope === '') throw new Error(`the package in ${root} exports "${target}", which reaches every file in it, so the files git ignores cannot be bounded`);
  if (scope === '..' || scope.startsWith(`..${sep}`) || isAbsolute(scope)) {
    throw new Error(`the package in ${root} names "${target}", which is outside the package`);
  }
  return { parts: scope.split(sep), star: star !== -1 };
}

const prefixes = (parts: string[]) => parts.map((_, n) => parts.slice(0, n + 1).join('/'));

async function ignoredUnder(root: string, parts: string[]): Promise<string[]> {
  const listing = await gitNames(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '--', `${parts.join('/')}/`]);
  return listing
    .map((entry) => entry.replace(/\/$/, ''))
    .filter((path) => !path.split('/').includes('node_modules'));
}

// checkoutRevision sees only what git tracks, and a package often loads build output git ignores.
async function ignoredEntryPointsHash(root: string): Promise<string> {
  const manifest = await readIfExists(join(root, 'package.json'), fs.readFile);
  const pkg = (manifest === undefined ? {} : JSON.parse(manifest.toString('utf-8'))) as Record<string, unknown>;
  const targets = entryTargets([pkg.main, pkg.module, pkg.exports]);
  if (targets.length === 0) targets.push('index.js');

  const hashed = new Map<string, string>();
  const hashPath = async (path: string) => {
    if (hashed.has(path)) return;
    const full = join(root, path);
    const stat = await readIfExists(full, fs.stat);
    hashed.set(path, stat === undefined ? 'absent' : stat.isDirectory() ? await folderContentHash(full) : sha256Hex(await fs.readFile(full)));
  };
  const scopes = targets.map((target) => entryScope(root, target));
  const ignoredPaths = await ignoredByGit(root, [...new Set(scopes.flatMap(({ parts }) => prefixes(parts)))]);
  for (const { parts, star } of scopes) {
    const ignored = prefixes(parts).find((prefix) => ignoredPaths.has(prefix));
    if (ignored !== undefined) await hashPath(ignored);
    else if (star) for (const path of await ignoredUnder(root, parts)) await hashPath(path);
  }
  return sha256Hex(JSON.stringify([...hashed].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

// A published version is immutable so it names an installed copy; a checkout adds its commit and changes so editing BoardSmith counts.
async function toolRevision(root: string): Promise<string> {
  const pkg = JSON.parse(await fs.readFile(join(root, 'package.json'), 'utf-8')) as { name: string; version: string };
  const release = `${pkg.name}@${pkg.version}`;
  const checkout = await checkoutRevision(root);
  return checkout === undefined ? release : `${release} ${checkout}`;
}

async function toolRevisions(projectDir: string): Promise<string> {
  const cli = await fs.realpath(boardsmithPackageRoot());
  const game = await gameBoardsmithRoot(projectDir);
  const revisions = await Promise.all([...new Set([cli, ...(game === undefined ? [] : [game])])].map(toolRevision));
  return `${revisions.join(' + ')}; game loads ${game === undefined ? 'no BoardSmith' : game}`;
}

async function installedPackagesHash(projectDir: string): Promise<string> {
  const records: string[] = [];
  for (const dir of ancestors(await fs.realpath(projectDir))) {
    const record = await readIfExists(join(dir, 'node_modules', '.package-lock.json'), fs.readFile);
    if (record === undefined) continue;
    const digest = sha256Hex(record);
    if (!records.includes(digest)) records.push(digest);
  }
  return sha256Hex(records.join('\0'));
}

async function folderContentHash(dir: string): Promise<string> {
  const hash = createHash('sha256');
  async function walk(folder: string): Promise<void> {
    const entries = (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = join(folder, entry.name);
      const name = relative(dir, path);
      if (entry.isSymbolicLink()) hash.update(`\0link ${name}\0${await fs.readlink(path)}`);
      else if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '.git') await walk(path);
      } else if (entry.isFile()) {
        hash.update(`\0file ${name}\0`);
        hash.update(await fs.readFile(path));
      }
    }
  }
  await walk(dir);
  return hash.digest('hex');
}

async function installedLinks(nodeModules: string): Promise<string[]> {
  const links: string[] = [];
  const entries = await readIfExists(nodeModules, (p) => fs.readdir(p, { withFileTypes: true }));
  for (const entry of entries ?? []) {
    if (entry.name.startsWith('.')) continue;
    const path = join(nodeModules, entry.name);
    if (entry.isSymbolicLink()) links.push(path);
    else if (entry.isDirectory() && entry.name.startsWith('@')) {
      for (const scoped of await fs.readdir(path, { withFileTypes: true })) {
        if (scoped.isSymbolicLink()) links.push(join(path, scoped.name));
      }
    }
  }
  return links;
}

async function linkedFolderName(target: string, link: string): Promise<string> {
  try {
    const checkout = await checkoutRevision(target);
    return checkout === undefined ? `content ${await folderContentHash(target)}` : `${checkout} ${await ignoredEntryPointsHash(target)}`;
  } catch (error) {
    throw new Error(`could not read ${target}, linked from ${link}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// npm's install record names a file: link, not what is behind it (#484); the link's own location is left out so a worktree matches its main checkout.
async function linkedPackagesHash(projectDir: string): Promise<string> {
  const repository = await fs.realpath((await git(projectDir, ['rev-parse', '--show-toplevel'])).trim());
  const game = await fs.realpath(projectDir);
  const gameFolders = new Set(ancestors(game));
  const named = new Map<string, string>();
  const scanned = new Set<string>();

  async function visitLink(link: string): Promise<void> {
    let target: string;
    try {
      target = await fs.realpath(link);
    } catch {
      const points = await fs.readlink(link);
      named.set(`missing ${link}`, points);
      return;
    }
    if (named.has(target) || isSameOrInside(repository, target) || target.split(sep).includes('node_modules')) return;
    named.set(target, await linkedFolderName(target, link));
    await scan(target);
  }

  async function scan(from: string): Promise<void> {
    for (const dir of ancestors(from)) {
      if (scanned.has(dir)) continue;
      scanned.add(dir);
      const record = await readIfExists(join(dir, 'node_modules', '.package-lock.json'), fs.readFile);
      if (record !== undefined && !gameFolders.has(dir)) named.set(`record ${dir}`, sha256Hex(record));
      for (const link of await installedLinks(join(dir, 'node_modules'))) await visitLink(link);
    }
  }
  await scan(game);
  return sha256Hex(JSON.stringify([...named].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

export interface ExecutionContext {
  readonly parts: Readonly<Record<'boardsmith' | 'installed' | 'linked', string>>;
}

const PART_NAMES: Readonly<Record<keyof ExecutionContext['parts'], string>> = {
  boardsmith: 'the BoardSmith this command runs and the game loads',
  installed: "the installed packages (npm's install records)",
  linked: 'the packages linked from outside the repository',
};

export async function captureExecutionContext(projectDir: string): Promise<ExecutionContext> {
  const linked = await linkedPackagesHash(projectDir).catch((error: unknown) => `unreadable: ${error instanceof Error ? error.message : String(error)}`);
  const [installed, boardsmith] = await Promise.all([installedPackagesHash(projectDir), toolRevisions(projectDir)]);
  return { parts: { boardsmith, installed, linked } };
}

export async function executionContextChange(projectDir: string, before: ExecutionContext): Promise<string | undefined> {
  const now = await captureExecutionContext(projectDir);
  const changed = (Object.keys(PART_NAMES) as (keyof ExecutionContext['parts'])[])
    .filter((part) => now.parts[part] !== before.parts[part])
    .map((part) => (part === 'boardsmith' ? `${PART_NAMES[part]} (was ${before.parts[part]}, now ${now.parts[part]})` : PART_NAMES[part]));
  return changed.length === 0 ? undefined : changed.join('; ');
}
