import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readIfExistsSync } from '../cli/lib/read-if-exists.js';
import type { Releases } from './registry.js';
import { alreadyReleased, type AddFile } from './release.js';

export function addToFolder(folder: string): AddFile {
  return async (key, bytes) => {
    const path = join(folder, key);
    mkdirSync(dirname(path), { recursive: true });
    // Linked in once whole, since a link never replaces a file and an interrupted write would leave part of one.
    const whole = `${path}.part`;
    // One an interruption left behind can be a link to the released file, so it is removed and never written into.
    rmSync(whole, { force: true });
    writeFileSync(whole, bytes);
    try {
      linkSync(whole, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (!readFileSync(path).equals(bytes)) throw alreadyReleased(key);
    } finally {
      rmSync(whole);
    }
  };
}

export function folderReleases(folder: string): Releases {
  return {
    async list({ prefix }) {
      const names = readIfExistsSync(join(folder, prefix), (dir) => readdirSync(dir)) ?? [];
      return { objects: names.map((name) => ({ key: prefix + name, uploaded: statSync(join(folder, prefix, name)).mtime })), truncated: false };
    },
    async head(key) {
      return existsSync(join(folder, key)) ? {} : null;
    },
    async get(key) {
      const bytes = readIfExistsSync(join(folder, key), (path) => readFileSync(path));
      return bytes === undefined ? null : { body: new Uint8Array(bytes), text: async () => bytes.toString('utf8') };
    },
  };
}
