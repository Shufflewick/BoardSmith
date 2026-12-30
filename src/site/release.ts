import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packAs } from '../cli/commands/pack.js';
import { npmPackedFiles } from '../cli/lib/npm-packed-files.js';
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

export async function packRelease(root: string): Promise<Release> {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string };
  if (!VERSION.test(pkg.version)) throw new Error(`"version" in package.json is ${JSON.stringify(pkg.version)}. A release needs three numbers, such as "0.1.0".`);
  const folder = mkdtempSync(join(tmpdir(), 'boardsmith-release-'));
  try {
    const packed = await packAs({ name: pkg.name, path: root }, folder, () => pkg.version);
    const tarball = readFileSync(join(folder, packed.tarball));
    const files = npmPackedFiles(root).map((path) => ({ path, content: readFileSync(join(root, path)) }));
    const dist = {
      integrity: `sha512-${digest('sha512', tarball, 'base64')}`,
      shasum: digest('sha1', tarball, 'hex'),
      fileCount: files.length,
      unpackedSize: files.reduce((total, { content }) => total + content.length, 0),
    };
    return { version: pkg.version, files, tarball, manifest: Buffer.from(JSON.stringify({ ...pkg, dist })) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// The manifest goes last: npm sees a version only once its manifest is there, so an interrupted release shows nobody half of one.
export async function addRelease(release: Release, add: AddFile): Promise<void> {
  await add(tarballKey(release.version), release.tarball);
  await add(manifestKey(release.version), release.manifest);
}
