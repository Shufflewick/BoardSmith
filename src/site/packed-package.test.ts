import { describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { cliBuildOptions } from '../cli/lib/build-cli.js';
import { npmPackedFiles } from '../cli/lib/npm-packed-files.js';
import { REPO_ROOT } from '../cli/spawn-cli.test-helper.js';
import { linkGameModules } from '../testing/installed-modules.test-helper.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { addToFolder, folderReleases } from './folder-releases.js';
import { packageProblems } from './package-check.js';
import { addRelease, packRelease } from './release.js';
import { requireStartCommands } from './site-command.js';

// Links every file the package ships, so `--changed` runs this when one alone changes.
import.meta.glob(['/src/**/*', '/docs/**/*.md', '/bin/*', '/README.md', '/LICENSE', '!/src/**/*.test.ts', '!/src/**/*.test-helper.*', '!/src/**/__fixtures__/**'], { query: '?raw' });

// Only BoardSmith's owner releases, from a Mac.
const WINDOWS = process.platform === 'win32';

const EXAMPLES = 'src/stepped/examples/';

// A copy, since packing writes to the folder it packs and this checkout's dist/ may be stale.
async function packThisPackage() {
  const copy = tempTree('bs-real-package-');
  for (const path of npmPackedFiles(REPO_ROOT).filter((file) => !file.startsWith('dist/'))) cpSync(join(REPO_ROOT, path), join(copy, path));
  await build({ ...cliBuildOptions(REPO_ROOT), outdir: join(copy, 'dist') });
  execFileSync('git', ['init', '-q'], { cwd: copy });
  const release = await packRelease(copy);

  const installed = tempTree('bs-real-install-');
  for (const { path, content } of release.files) {
    mkdirSync(dirname(join(installed, path)), { recursive: true });
    writeFileSync(join(installed, path), content);
  }
  linkGameModules(installed);
  const { stdout: help } = await promisify(execFile)(process.execPath, [join(installed, 'bin', 'boardsmith.js'), '--help']);

  const examples = release.files.map(({ path }) => path).filter((path) => path.startsWith(EXAMPLES));
  // Fails when an example imports a file the package leaves out.
  await build({ entryPoints: examples.map((path) => join(installed, path)), bundle: true, platform: 'node', format: 'esm', write: false, outdir: installed });

  const releases = tempTree('bs-real-releases-');
  await addRelease(release, addToFolder(releases));
  const refusal = await rejectionMessage(requireStartCommands(releases, folderReleases(releases)));
  return { files: release.files, examples, help, refusal };
}

// npm takes seconds, so it runs here, where no test timeout applies.
const { files, examples, help, refusal } = WINDOWS ? ({} as Awaited<ReturnType<typeof packThisPackage>>) : await packThisPackage();

describe.skipIf(WINDOWS)('the package as it would ship', () => {
  it('holds nothing a release refuses', () => {
    expect(packageProblems(files)).toEqual([]);
  });

  it('has no command to release or deploy, and none of the code that signs an upload', () => {
    expect(help).toMatch(/^ {2}init /m);
    expect(help).not.toMatch(/^ {2}(release|site) /m);
    const holding = files.filter(({ path, content }) => path.startsWith('src/site/') || /AWS4-HMAC-SHA256|Secret Access Key|Deploy token/.test(String(content)));
    expect(holding.map(({ path }) => path)).toEqual([]);
  });

  it("ships the examples ShufflewickPub's games tests build from, and no other", () => {
    expect(examples.map((path) => path.slice(EXAMPLES.length))).toEqual([
      'campfire.ts', 'checkers.recorded.json', 'checkers.ts', 'cribbage.ts', 'frontier.ts', 'hall.ts', 'notes.ts', 'season.ts', 'skirmish.ts',
    ]);
  });

  it('cannot be deployed until the home page\'s command makes a game with it (#2234)', () => {
    expect(refusal).toMatch(/Nothing was deployed.*boardsmith init my-game\n.*_npx cache/s);
  });
});
