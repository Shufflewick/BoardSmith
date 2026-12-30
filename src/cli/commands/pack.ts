import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { styleText } from 'node:util';
import ora from 'ora';
import { getProjectContext } from '../lib/project-context.js';
import { buildCli, CLI_OUTFILE } from '../lib/build-cli.js';
import { resolveUserPath } from '../lib/user-path.js';
import { withCleanupAfter } from '../lib/command-build-dir.js';
import { takeOsLock } from '../lib/os-lock.js';
import { gitOutput } from '../lib/git-output.js';
import { filesContentHash } from '../lib/hash.js';
import { npmPackedFiles } from '../lib/npm-packed-files.js';
import { npmCommand } from '../lib/npm-command.js';

interface PackOptions {
  outDir?: string;
}

interface PackageInfo {
  name: string;
  path: string;
  version: string;
  revision: number;
}

interface PackResult {
  name: string;
  tarball: string;
  packVersion: string;
}

function readPackage(root: string): PackageInfo {
  const pkgJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
  return {
    name: pkgJson.name,
    path: root,
    version: pkgJson.version || '0.0.1',
    revision: readContractRevision(root),
  };
}

// Read from disk, not ENGINE_REVISION: the running CLI can be older than the tree it packs.
export function readContractRevision(root: string): number {
  const contractPath = join(root, 'src', 'contract', 'engine-contract.json');
  if (!existsSync(contractPath)) {
    throw new Error(
      `No engine contract at ${contractPath}. Run boardsmith pack from the BoardSmith repository root.`,
    );
  }
  const revision: unknown = JSON.parse(readFileSync(contractPath, 'utf-8')).revision;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) {
    throw new Error(
      `${contractPath} has no valid revision (found ${JSON.stringify(revision)}). ` +
        'Restore it from git before packing.',
    );
  }
  return revision;
}

function packedContentHash(pkgPath: string): string {
  return filesContentHash(pkgPath, npmPackedFiles(pkgPath)).slice(0, 12);
}

// Tree-derived so repacking is byte-identical (#434); joined by - since an all-digit hash with a leading zero is invalid semver alone.
function packVersion(pkg: PackageInfo): string {
  return `${pkg.version}-r${pkg.revision}-${packedContentHash(pkg.path)}`;
}

function tarballsIn(dir: string): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.tgz'));
}

// npm pack writes into the package dir, and a stray .tgz or rewritten package.json dirties the checkout being packed, so every path cleans up (#239, #744).
async function packPackage(
  pkgPath: string,
  outputDir: string,
  version: string
): Promise<string> {
  const pkgJsonPath = join(pkgPath, 'package.json');
  const originalContent = readFileSync(pkgJsonPath, 'utf-8');
  const pkgJson = JSON.parse(originalContent);
  const preexisting = new Set(tarballsIn(pkgPath));
  let npm: ChildProcess | undefined;

  const restore = (): void => {
    writeFileSync(pkgJsonPath, originalContent);
    for (const file of tarballsIn(pkgPath)) {
      if (!preexisting.has(file)) rmSync(join(pkgPath, file), { force: true });
    }
  };
  // 'exit', not 'close': a prepack script's own children can hold npm's output open.
  const stopNpm = async (): Promise<void> => {
    if (!npm || npm.exitCode !== null || npm.signalCode !== null) return;
    const exited = once(npm, 'exit');
    npm.kill();
    await exited;
  };

  return withCleanupAfter(restore, async () => {
    pkgJson.version = version;
    writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, null, 2) + '\n');

    // Asynchronous, so a SIGINT or SIGTERM reaches the restore while npm runs.
    const pack = npmCommand(['pack']);
    npm = spawn(pack.command, pack.args, { cwd: pkgPath, stdio: ['ignore', 'ignore', 'pipe'], shell: pack.shell });
    let stderr = '';
    npm.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const [code, signal] = await once(npm, 'close');
    if (code !== 0) throw new Error(`npm pack exited with ${code ?? signal}: ${stderr.trim()}`);

    const tarballName = `${pkgJson.name.replace('@', '').replace('/', '-')}-${version}.tgz`;
    const generatedTarball = join(pkgPath, tarballName);

    const destTarball = join(outputDir, tarballName);
    if (existsSync(generatedTarball)) {
      renameSync(generatedTarball, destTarball);
    } else {
      const files = tarballsIn(pkgPath).filter((f) => !preexisting.has(f));
      if (files.length === 1) {
        renameSync(join(pkgPath, files[0]), destTarball);
      } else {
        throw new Error(`Could not find generated tarball in ${pkgPath}`);
      }
    }

    return basename(destTarball);
  }, stopNpm);
}

// In the git dir, so a second pack never reads the first one's rewritten package.json as the original (#744).
async function packLockFile(pkgPath: string): Promise<string> {
  try {
    const gitDir = await gitOutput(pkgPath, ['rev-parse', '--absolute-git-dir']);
    return join(gitDir.trim(), 'boardsmith-pack.flock');
  } catch {
    throw new Error(`${pkgPath} is not a git checkout. Run boardsmith pack from the BoardSmith repository root.`);
  }
}

export function packInto(pkg: PackageInfo, outputPath: string): Promise<PackResult> {
  return packAs(pkg, outputPath, () => packVersion(pkg));
}

// The version is worked out under the lock, since another pack rewrites the package.json it reads.
export async function packAs(pkg: Pick<PackageInfo, 'name' | 'path'>, outputPath: string, versionOf: () => string): Promise<PackResult> {
  const createdRoot = mkdirSync(outputPath, { recursive: true });

  try {
    const lock = await takeOsLock(await packLockFile(pkg.path), 'boardsmith pack', `boardsmith pack of ${pkg.name}`);
    if (typeof lock === 'string') throw new Error(lock);
    try {
      const version = versionOf();
      const tarball = await packPackage(pkg.path, outputPath, version);
      return { name: pkg.name, tarball, packVersion: version };
    } catch (error) {
      throw new Error(
        `npm pack failed for ${pkg.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      await lock.release();
    }
  } catch (error) {
    if (createdRoot !== undefined) {
      rmSync(createdRoot, { recursive: true, force: true });
    }
    throw error;
  }
}

export function validateRepoRoot(cwd: string): void {
  const rootPkgJson = join(cwd, 'package.json');

  if (!existsSync(rootPkgJson)) {
    console.error(styleText('red', 'Error: package.json not found'));
    console.error(styleText('dim', 'Make sure you are in the BoardSmith repository root'));
    process.exit(1);
  }

  if (!existsSync(join(cwd, 'src', 'stepped'))) {
    console.error(styleText('red', 'Error: This command must be run from the BoardSmith repository root'));
    console.error(styleText('dim', 'Current directory does not contain src/stepped/'));
    process.exit(1);
  }
}

const DEFAULT_OUT_DIR = '.boardsmith/tarballs';

export function packOutputDir(cwd: string, outDir: string | undefined): string {
  return resolveUserPath(cwd, outDir ?? DEFAULT_OUT_DIR);
}

export async function packCommand(options: PackOptions): Promise<void> {
  const cwd = process.cwd();
  const outputPath = packOutputDir(cwd, options.outDir);

  if (getProjectContext(cwd) === 'standalone') {
    console.error(styleText('red', 'Error: boardsmith pack is for packaging the BoardSmith library itself'));
    console.error(styleText('dim', 'You are in a standalone game project.'));
    console.error(styleText('dim', 'Games install BoardSmith from a tarball or a local file: link.'));
    process.exit(1);
  }

  validateRepoRoot(cwd);

  console.log(styleText('cyan', '\nBoardSmith Pack\n'));

  // An installed BoardSmith runs dist/, so it is rebuilt here and a tarball never carries a CLI older than its sources.
  const cliSpinner = ora('Building CLI bundle...').start();
  try {
    await buildCli(cwd);
    cliSpinner.succeed(`CLI bundle built (${CLI_OUTFILE})`);
  } catch (error) {
    cliSpinner.fail('CLI bundle build failed');
    console.error(styleText('red', error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }

  const pkg = readPackage(cwd);
  const packSpinner = ora(`Packing ${pkg.name}...`).start();
  let result: PackResult;
  try {
    result = await packInto(pkg, outputPath);
  } catch (error) {
    packSpinner.fail('Pack failed');
    // Rethrown rather than exited: cli.ts reports a thrown Error as one clean line, and packInto has already restored what it touched.
    throw error;
  }
  packSpinner.succeed(`Packed ${pkg.name}`);

  console.log(styleText('green', '\nPack complete!\n'));
  console.log(styleText('dim', `Output: ${outputPath}/`));
  console.log(styleText('dim', `Tarball: ${result.tarball}`));

  console.log(styleText('cyan', '\nNext steps:'));
  console.log(styleText('dim', '  In your consumer project:'));
  console.log(styleText('dim', `  npm install ${outputPath}/${result.tarball}`));
  console.log('');
}
