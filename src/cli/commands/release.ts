import { addToFolder } from '../../site/folder-releases.js';
import { packageProblems } from '../../site/package-check.js';
import { addToR2, BUCKET, type ReleaseKey } from '../../site/r2.js';
import { addRelease, packRelease, type AddFile, type Release } from '../../site/release.js';
import { askOwner, requireOwner, type Ask } from '../lib/ask-owner.js';
import { buildCli } from '../lib/build-cli.js';
import { gitOutput } from '../lib/git-output.js';
import { resolveUserPath } from '../lib/user-path.js';
import { formatBytes } from '../lib/zip.js';
import { validateRepoRoot } from './pack.js';

export interface ReleaseRun {
  readonly ask: Ask;
  readonly say: (line: string) => void;
  readonly bucket: (key: ReleaseKey) => AddFile;
}

// What goes public is what was reviewed and merged, never this checkout's own state.
export async function requireMerged(root: string): Promise<void> {
  if ((await gitOutput(root, ['status', '--porcelain'])).trim() !== '') throw new Error('This checkout has uncommitted changes. Commit and merge them, or set them aside, then run this again.');
  await gitOutput(root, ['fetch', '--quiet', 'origin', 'main']);
  const [here, main] = await Promise.all(['HEAD', 'FETCH_HEAD'].map((ref) => gitOutput(root, ['rev-parse', ref])));
  if (here !== main) throw new Error("This checkout is not at origin's main. Run `git checkout main` and `git pull`, then run this again.");
}

function describe({ version, files, tarball }: Release): string {
  const size = files.reduce((total, { content }) => total + content.length, 0);
  return [...files.map(({ path, content }) => `${formatBytes(content.length).padStart(10)}  ${path}`), '', `Version ${version}: ${files.length} files, ${formatBytes(size)}, a ${formatBytes(tarball.length)} download.`].join('\n');
}

async function askForKey(ask: Ask): Promise<ReleaseKey> {
  const endpoint = await ask('S3 endpoint of the release key: ');
  if (endpoint === '') throw new Error('No key was given. Nothing was released.');
  if (!/^https:\/\/[0-9a-f]{32}(?:\.[a-z]+)?\.r2\.cloudflarestorage\.com\/?$/.test(endpoint)) {
    throw new Error('That is not the address of an R2 account, which looks like https://<account id>.r2.cloudflarestorage.com. Nothing was released.');
  }
  return { endpoint, keyId: await ask('Access Key ID: '), secret: await ask('Secret Access Key (not shown): ', { hidden: true }) };
}

export async function release(root: string, to: string | undefined, { ask, say, bucket }: ReleaseRun): Promise<void> {
  const packed = await packRelease(root);
  say(describe(packed));
  const problems = packageProblems(packed.files);
  if (problems.length > 0) throw new Error(`Nothing was released, because of what the package holds:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
  if (to !== undefined) {
    await addRelease(packed, addToFolder(to));
    say(`Added version ${packed.version} to ${to}.`);
    return;
  }
  say(`\nThis makes version ${packed.version} public. It can never be changed or removed.\nTo release it, paste the release key for the ${BUCKET} bucket. To stop, press Ctrl+C.\n`);
  await addRelease(packed, bucket(await askForKey(ask)));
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
