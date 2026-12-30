import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { packAs } from '../cli/commands/pack.js';
import { VERSION, manifestKey, tarballKey } from './registry.js';

export interface PackedFile {
  readonly path: string;
  readonly content: Buffer;
}

export interface Release {
  readonly version: string;
  readonly files: readonly PackedFile[];
  readonly tarball: Buffer;
  readonly manifest: Buffer;
}

// Resolves once the key holds exactly these bytes for good, and throws alreadyReleased when it holds others.
export type AddFile = (key: string, bytes: Buffer) => Promise<void>;

export const alreadyReleased = (key: string): Error =>
  new Error(`${key} is already released with other contents, and a released version never changes. Raise "version" in package.json, merge that, and release again.`);

const digest = (algorithm: string, bytes: Buffer, encoding: 'hex' | 'base64'): string => createHash(algorithm).update(bytes).digest(encoding);

// Read from the tarball, since what a checkout holds can differ from what was packed.
function unpacked(tarball: string, folder: string): PackedFile[] {
  execFileSync('tar', ['-xzf', tarball, '-C', folder]);
  const root = join(folder, 'package');
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => ({ path: relative(root, path), content: readFileSync(path) }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

export async function packRelease(root: string): Promise<Release> {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string };
  if (!VERSION.test(pkg.version)) throw new Error(`"version" in package.json is ${JSON.stringify(pkg.version)}. A release needs three numbers, such as "0.1.0".`);
  const folder = mkdtempSync(join(tmpdir(), 'boardsmith-release-'));
  try {
    const packed = await packAs({ name: pkg.name, path: root }, folder, () => pkg.version);
    const tarball = readFileSync(join(folder, packed.tarball));
    const files = unpacked(join(folder, packed.tarball), folder);
    const dist = {
      integrity: `sha512-${digest('sha512', tarball, 'base64')}`,
      shasum: digest('sha1', tarball, 'hex'),
      fileCount: files.length,
      unpackedSize: files.reduce((total, { content }) => total + content.length, 0),
    };
    // An install needs neither of these, so the public list of versions leaves them out.
    const { scripts: _scripts, devDependencies: _devDependencies, ...published } = JSON.parse(String(files.find(({ path }) => path === 'package.json')!.content));
    return { version: pkg.version, files, tarball, manifest: Buffer.from(JSON.stringify({ ...published, dist })) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// The manifest goes last: npm sees a version only once its manifest is there, so an interrupted release shows nobody half of one.
export async function addRelease(release: Release, add: AddFile): Promise<void> {
  await add(tarballKey(release.version), release.tarball);
  await add(manifestKey(release.version), release.manifest);
}
