import { gitBytes, gitNames, gitOutput as git } from './git-output.js';
import { DESIGN_DIR } from './project-paths.js';

export interface ChunkCommit {
  hash: string;
  label: string;
}

export function commitName({ hash, label }: ChunkCommit): string {
  return `${hash.slice(0, 10)} (${label})`;
}

// MERGE_HEAD too, because chunk-merge runs every check on the combined tree before committing the merge (#435).
async function checkoutTips(projectDir: string): Promise<string[]> {
  const merging = await git(projectDir, ['rev-parse', '--quiet', '--verify', 'MERGE_HEAD^{commit}']).catch(() => '');
  return merging.trim() === '' ? ['HEAD'] : ['HEAD', 'MERGE_HEAD'];
}

async function readChunkLog(projectDir: string, slug: string, unpushed = false): Promise<{ hash: string; parents: string[]; subject: string }[]> {
  let log: string;
  try {
    log = await git(projectDir, ['log', '--topo-order', '--format=%H%x09%P%x09%s', ...(await checkoutTips(projectDir)), ...(unpushed ? ['--not', '--remotes'] : []), '--']);
  } catch {
    throw new Error(
      `${projectDir} is not a git repository with commits.\n` +
        'The build skill commits every step (state-machine.md "Git Protocol"); initialise git and commit first.',
    );
  }
  const prefix = `chunk-${slug}/`;
  return log
    .split('\n')
    .map((line) => line.split('\t'))
    .filter(([, , subject]) => subject?.startsWith(prefix))
    .map(([hash, parents, subject]) => ({ hash, parents: parents.split(' ').filter(Boolean), subject }));
}

async function chunkLog(projectDir: string, slug: string): Promise<{ hash: string; parents: string[]; subject: string }[]> {
  const commits = await readChunkLog(projectDir, slug);
  if (commits.length === 0) {
    throw new Error(
      `No commit for chunk "${slug}" yet: none of its commit messages starts with "chunk-${slug}/".\n` +
        `Commit each finished step as "chunk-${slug}/step-<name>" (state-machine.md "Git Protocol"), then run this again.`,
    );
  }
  return commits;
}

export async function findChunkCommits(projectDir: string, slug: string): Promise<Set<string>> {
  return new Set((await chunkLog(projectDir, slug)).map((c) => c.hash));
}

const BEFORE_SPEC = new Set(['step-investigate', 'step-redteam', 'step-ask']);

export async function chunkBeforeSpec(projectDir: string, slug: string): Promise<boolean> {
  return (await chunkLog(projectDir, slug)).every((c) => writesOnlyDesign(slug, c.subject));
}

function writesOnlyDesign(slug: string, subject: string): boolean {
  const name = subject.slice(`chunk-${slug}/`.length).split(/[\s:]/)[0];
  return BEFORE_SPEC.has(name) || name.startsWith('record-');
}

export async function designOnlyCodeChanges(projectDir: string, slug: string): Promise<{ commit: ChunkCommit; files: string[] }[]> {
  const found: { commit: ChunkCommit; files: string[] }[] = [];
  for (const c of (await readChunkLog(projectDir, slug, true)).reverse()) {
    if (!writesOnlyDesign(slug, c.subject)) continue;
    // --cc lists a merge commit's own changes: the files it left unlike every parent.
    const changed = await gitNames(projectDir, ['diff-tree', '--root', '--cc', '--no-commit-id', '--name-only', '-r', '--relative', c.hash]);
    const files = changed.filter((f) => !f.startsWith(`${DESIGN_DIR}/`));
    if (files.length > 0) found.push({ commit: { hash: c.hash, label: c.subject }, files });
  }
  return found;
}

const baseOf = (commits: Awaited<ReturnType<typeof chunkLog>>) => commits[commits.length - 1].parents[0];

export async function chunkHistory(projectDir: string, slug: string): Promise<ChunkCommit[]> {
  const commits = await chunkLog(projectDir, slug);
  const history: ChunkCommit[] = commits.map((c) => ({ hash: c.hash, label: c.subject }));
  const base = baseOf(commits);
  return base === undefined ? history : [...history, { hash: base, label: `base of chunk-${slug}` }];
}

export async function chunkVerifyBase(projectDir: string, slug: string): Promise<string> {
  const commits = await chunkLog(projectDir, slug);
  const base = baseOf(commits);
  if (base === undefined) {
    throw new Error(
      `Chunk "${slug}"'s first commit (${commits[commits.length - 1].hash.slice(0, 12)}) is the repository's first commit, ` +
        'so there is no commit before it to measure the chunk\'s change from. Commit the project as it stood before the ' +
        `chunk (its scaffold) first, then the chunk's work as "chunk-${slug}/step-<name>" commits.`,
    );
  }
  return base;
}

export type PinnedCommit = { ok: true; commit: ChunkCommit } | { ok: false; problem: string };

export function chunkPins(projectDir: string, slug: string): (ref: string) => Promise<PinnedCommit> {
  let history: Promise<ChunkCommit[]> | undefined;
  return async (ref) => {
    history ??= chunkHistory(projectDir, slug);
    try {
      return pinnedCommit(await history, slug, ref);
    } catch (error) {
      return { ok: false, problem: (error as Error).message.replace(/\n/g, ' ') };
    }
  };
}

function pinnedCommit(history: ChunkCommit[], slug: string, ref: string): PinnedCommit {
  const found = history.find((c) => c.hash.startsWith(ref.toLowerCase()));
  if (found) return { ok: true, commit: found };
  const listed = history.map((c) => `${c.hash.slice(0, 10)} (${c.label})`).join(', ');
  return {
    ok: false,
    problem: `${ref} is not a commit of chunk "${slug}". Pin a quote to the chunk's base commit or one of its own commits: ${listed}.`,
  };
}

export async function fileAtCommit(projectDir: string, commit: string, rel: string): Promise<string | undefined> {
  return (await blobAtCommit(projectDir, commit, rel))?.toString('utf-8');
}

export async function blobAtCommit(projectDir: string, commit: string, rel: string): Promise<Buffer | undefined> {
  try {
    return await gitBytes(projectDir, ['show', `${commit}:./${rel}`]);
  } catch {
    return undefined;
  }
}
