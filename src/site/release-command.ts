import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askOwner, requireSame, requireYes, type Ask } from './ask-owner.js';
import { addToBucket } from './bucket.js';
import { signIn } from './cloudflare.js';
import { addToFolder } from './folder-releases.js';
import { packageProblems } from './package-check.js';
import { addRelease, packRelease, type AddFile, type Release } from './release.js';
import { buildCli, CLI_OUTFILES } from '../cli/lib/build-cli.js';
import { withDirRemovedAfter } from '../cli/lib/command-build-dir.js';
import { gitOutput, unignoredFiles } from '../cli/lib/git-output.js';
import { resolveUserPath } from '../cli/lib/user-path.js';
import { formatBytes } from '../cli/lib/zip.js';
import { validateRepoRoot } from '../cli/commands/pack.js';

export interface ReleaseRun {
  readonly named: string | undefined;
  readonly to: string | undefined;
  readonly ask: Ask | undefined;
  readonly say: (line: string) => void;
  readonly bucket: () => Promise<AddFile>;
}

// What goes public is what was reviewed and merged, never this checkout's own state. Gives the commit it is at.
export async function requireMerged(root: string): Promise<string> {
  if ((await gitOutput(root, ['status', '--porcelain', '--untracked-files=all'])).trim() !== '') throw new Error('This checkout has uncommitted changes. Commit and merge them, or set them aside, then run this again.');
  await gitOutput(root, ['fetch', '--quiet', 'origin', 'main']);
  const [here, main] = await Promise.all([gitOutput(root, ['rev-parse', 'HEAD']), gitOutput(root, ['rev-parse', 'FETCH_HEAD'])]);
  if (here !== main) throw new Error("This checkout is not at origin's main. Run `git checkout main` and `git pull`, then run this again.");
  return here;
}

// Everything that goes public is read from this copy, since the checkout can change while its owner is asked and its checks run.
export async function withMergedCopy(root: string, use: (copy: string, commit: string) => Promise<void>): Promise<void> {
  const commit = await requireMerged(root);
  await withDirRemovedAfter(mkdtempSync(join(tmpdir(), 'boardsmith-merged-')), async (copy) => {
    await gitOutput(root, ['clone', '--quiet', '--shared', '--no-checkout', root, copy]);
    await gitOutput(copy, ['checkout', '--quiet', '--detach', commit.trim()]);
    await use(copy, commit);
  });
}

function describe({ version, files, tarball }: Release): string {
  const size = files.reduce((total, { content }) => total + content.length, 0);
  return [...files.map(({ path, content }) => `${formatBytes(content.length).padStart(10)}  ${path}`), '', `Version ${version}: ${files.length} files, ${formatBytes(size)}, a ${formatBytes(tarball.length)} download.`].join('\n');
}

const COMMAND = 'boardsmith release';

export async function release(root: string, { named, to, ask, say, bucket }: ReleaseRun): Promise<void> {
  const packed = await packRelease(root);
  say(describe(packed));
  const reviewed = new Set([...(await unignoredFiles(root)), ...CLI_OUTFILES]);
  const problems = [
    ...packageProblems(packed.files),
    ...packed.files.filter(({ path }) => !reviewed.has(path)).map(({ path }) => `${path} is ignored by git, so it was never reviewed. Delete it, or commit it if the package needs it.`),
  ];
  if (problems.length > 0) throw new Error(`Nothing was released, because of what the package holds:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
  if (to !== undefined) {
    requireSame(COMMAND, packed.version, named);
    await addRelease(packed, addToFolder(to));
    say(`Added version ${packed.version} to ${to}.`);
    return;
  }
  say(`\nReleasing version ${packed.version} makes it public. It can never be changed or removed.\n`);
  await requireYes(COMMAND, packed.version, named, ask);
  await addRelease(packed, await bucket());
  say(`\nReleased version ${packed.version}. npm offers it within a minute, once the site is deployed (\`boardsmith site deploy\`).`);
}

export async function releaseCommand(named: string | undefined, options: { to?: string }): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  const releaseFrom = async (source: string): Promise<void> => {
    await buildCli(source);
    await release(source, {
      named,
      to: options.to === undefined ? undefined : resolveUserPath(root, options.to),
      ask: askOwner(),
      say: console.log,
      bucket: async () => addToBucket(await signIn()),
    });
  };
  await (options.to === undefined ? withMergedCopy(root, releaseFrom) : releaseFrom(root));
}
