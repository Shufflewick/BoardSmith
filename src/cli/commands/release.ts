import { addToFolder } from '../../site/folder-releases.js';
import { packageProblems } from '../../site/package-check.js';
import { addToR2, BUCKET, type ReleaseKey } from '../../site/r2.js';
import { addRelease, packRelease, type AddFile, type Release } from '../../site/release.js';
import { askOwner, requireOwner, type Ask } from '../lib/ask-owner.js';
import { buildCli, CLI_OUTFILES } from '../lib/build-cli.js';
import { gitOutput, unignoredFiles } from '../lib/git-output.js';
import { resolveUserPath } from '../lib/user-path.js';
import { formatBytes } from '../lib/zip.js';
import { validateRepoRoot } from './pack.js';

export interface ReleaseRun {
  readonly ask: Ask;
  readonly say: (line: string) => void;
  readonly bucket: (key: ReleaseKey) => Promise<AddFile>;
}

// What goes public is what was reviewed and merged, never this checkout's own state.
export async function requireMerged(root: string): Promise<void> {
  if ((await gitOutput(root, ['status', '--porcelain', '--untracked-files=all'])).trim() !== '') throw new Error('This checkout has uncommitted changes. Commit and merge them, or set them aside, then run this again.');
  await gitOutput(root, ['fetch', '--quiet', 'origin', 'main']);
  const [here, main] = await Promise.all(['HEAD', 'FETCH_HEAD'].map((ref) => gitOutput(root, ['rev-parse', ref])));
  if (here !== main) throw new Error("This checkout is not at origin's main. Run `git checkout main` and `git pull`, then run this again.");
}

function describe({ version, files, tarball }: Release): string {
  const size = files.reduce((total, { content }) => total + content.length, 0);
  return [...files.map(({ path, content }) => `${formatBytes(content.length).padStart(10)}  ${path}`), '', `Version ${version}: ${files.length} files, ${formatBytes(size)}, a ${formatBytes(tarball.length)} download.`].join('\n');
}

async function askForKey(ask: Ask): Promise<ReleaseKey> {
  const answer = async (...question: Parameters<Ask>): Promise<string> => {
    const text = await ask(...question);
    if (text === '') throw new Error('Part of the key was left empty. Nothing was released.');
    return text;
  };
  const endpoint = await answer('S3 endpoint of the release key: ');
  if (!/^https:\/\/[0-9a-f]{32}(?:\.[a-z]+)?\.r2\.cloudflarestorage\.com\/?$/.test(endpoint)) {
    throw new Error('That is not the address of an R2 account, which looks like https://<account id>.r2.cloudflarestorage.com. Nothing was released.');
  }
  return { endpoint, keyId: await answer('Access Key ID: '), secret: await answer('Secret Access Key (not shown): ', { hidden: true }) };
}

export async function release(root: string, to: string | undefined, { ask, say, bucket }: ReleaseRun): Promise<void> {
  const packed = await packRelease(root);
  say(describe(packed));
  const reviewed = new Set([...(await unignoredFiles(root)), ...CLI_OUTFILES]);
  const problems = [
    ...packageProblems(packed.files),
    ...packed.files.filter(({ path }) => !reviewed.has(path)).map(({ path }) => `${path} is ignored by git, so it was never reviewed. Delete it, or commit it if the package needs it.`),
  ];
  if (problems.length > 0) throw new Error(`Nothing was released, because of what the package holds:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
  if (to !== undefined) {
    await addRelease(packed, addToFolder(to));
    say(`Added version ${packed.version} to ${to}.`);
    return;
  }
  say(`\nThis makes version ${packed.version} public. It can never be changed or removed.\nTo release it, paste the release key for the ${BUCKET} bucket. To stop, press Ctrl+C.\n`);
  await addRelease(packed, await bucket(await askForKey(ask)));
  say(`\nReleased version ${packed.version}. npm offers it within a minute.`);
}

export async function releaseCommand(options: { to?: string }): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  if (options.to === undefined) {
    requireOwner('boardsmith release');
    await requireMerged(root);
  }
  await buildCli(root);
  await release(root, options.to === undefined ? undefined : resolveUserPath(root, options.to), { ask: askOwner, say: console.log, bucket: addToR2 });
}
