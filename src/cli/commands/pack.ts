import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, renameSync, rmSync, copyFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { execSync, spawn, type ChildProcess } from 'node:child_process';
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

interface PackOptions {
  outDir?: string;
  // Every target gets one pack: a split between games/ and executor/ lets the platform accept a bundle it cannot run.
  target?: string[];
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
    name: pkgJson.name || 'boardsmith',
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

// npm pack writes into the package dir, and a stray .tgz or rewritten package.json stops vendor:boardsmith, so every path cleans up (#239, #744).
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
    npm = spawn('npm', ['pack'], { cwd: pkgPath, stdio: ['ignore', 'ignore', 'pipe'] });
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

export async function packInto(pkg: PackageInfo, outputPath: string): Promise<PackResult> {
  const createdRoot = mkdirSync(outputPath, { recursive: true });

  try {
    const lock = await takeOsLock(await packLockFile(pkg.path), 'boardsmith pack', `boardsmith pack of ${pkg.name}`);
    if (typeof lock === 'string') throw new Error(lock);
    try {
      const version = packVersion(pkg);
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

export function pruneStaleTarballs(vendorDir: string, keep: string, packageName: string): string[] {
  if (!existsSync(vendorDir)) return [];

  // The version must start with a digit: a bare startsWith would also delete boardsmith-extras-1.0.0.tgz.
  const tarballName = packageName.replace('@', '').replace('/', '-');
  const escaped = tarballName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}-\\d[^/]*\\.tgz$`);
  const removed: string[] = [];

  for (const file of readdirSync(vendorDir)) {
    if (!file.endsWith('.tgz') || file === keep) continue;
    if (!pattern.test(file)) continue;
    rmSync(join(vendorDir, file));
    removed.push(file);
  }

  return removed;
}

async function integrateWithTarget(
  targetPath: string,
  sourceDir: string,
  result: PackResult
): Promise<void> {
  const absoluteTarget = resolveUserPath(process.cwd(), targetPath);
  const targetPkgJsonPath = join(absoluteTarget, 'package.json');

  if (!existsSync(targetPkgJsonPath)) {
    console.error(styleText('red', `Error: No package.json found at ${absoluteTarget}`));
    console.error(styleText('dim', 'Make sure the target path is a valid npm project'));
    process.exit(1);
  }

  console.log(styleText('cyan', '\nIntegrating with target project...\n'));

  const vendorDir = join(absoluteTarget, 'vendor');
  if (!existsSync(vendorDir)) {
    mkdirSync(vendorDir, { recursive: true });
    console.log(styleText('dim', `Created ${vendorDir}`));
  }

  const copySpinner = ora('Copying the tarball to vendor/').start();
  copyFileSync(join(sourceDir, result.tarball), join(vendorDir, result.tarball));
  copySpinner.succeed(`Copied ${result.tarball} to vendor/`);

  const pruned = pruneStaleTarballs(vendorDir, result.tarball, result.name);
  if (pruned.length > 0) {
    console.log(styleText('dim', `Removed ${pruned.length} stale tarball(s): ${pruned.join(', ')}`));
  }

  const targetPkgJson = JSON.parse(readFileSync(targetPkgJsonPath, 'utf-8'));
  const spec = `file:./vendor/${result.tarball}`;
  const updatedDeps: string[] = [];
  for (const field of ['dependencies', 'devDependencies'] as const) {
    if (targetPkgJson[field]?.[result.name] !== undefined) {
      targetPkgJson[field][result.name] = spec;
      updatedDeps.push(`${field}.${result.name}`);
    }
  }

  if (updatedDeps.length === 0) {
    console.log(styleText('yellow', `No ${result.name} dependency found in target package.json`));
    console.log(styleText('dim', 'Tarball copied but no dependencies updated'));
    return;
  }

  targetPkgJson.overrides = { ...targetPkgJson.overrides, [result.name]: spec };
  console.log(styleText('dim', 'Added an override for nested dependency resolution'));

  writeFileSync(targetPkgJsonPath, JSON.stringify(targetPkgJson, null, 2) + '\n');
  console.log(styleText('dim', `Updated ${updatedDeps.length} dependencies in package.json`));

  const installSpinner = ora('Running npm install in target...').start();
  try {
    execSync('npm install', {
      cwd: absoluteTarget,
      stdio: 'pipe',
    });
    installSpinner.succeed('npm install completed');
  } catch (error) {
    installSpinner.fail('npm install failed');
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(styleText('red', `  ${errorMessage}`));
    process.exit(1);
  }

  console.log(styleText('green', '\nTarget integration complete!\n'));
  console.log(styleText('dim', 'Updated dependencies:'));
  for (const dep of updatedDeps) {
    console.log(styleText('dim', `  ${dep}`));
  }
  console.log('');
}

function validateRepoRoot(cwd: string): void {
  const rootPkgJson = join(cwd, 'package.json');

  if (!existsSync(rootPkgJson)) {
    console.error(styleText('red', 'Error: package.json not found'));
    console.error(styleText('dim', 'Make sure you are in the BoardSmith repository root'));
    process.exit(1);
  }

  const srcEngine = join(cwd, 'src', 'engine');
  if (!existsSync(srcEngine)) {
    console.error(styleText('red', 'Error: This command must be run from the BoardSmith repository root'));
    console.error(styleText('dim', 'Current directory does not contain src/engine/'));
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
    console.error(styleText('dim', 'Games depend on boardsmith from npm or a local file: link.'));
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

  const targets = options.target ?? [];
  if (targets.length > 0) {
    for (const target of targets) {
      await integrateWithTarget(target, outputPath, result);
    }
  } else {
    console.log(styleText('cyan', '\nNext steps:'));
    console.log(styleText('dim', '  In your consumer project:'));
    console.log(styleText('dim', `  npm install ${outputPath}/${result.tarball}`));
    console.log('');
  }
}
