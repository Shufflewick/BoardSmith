import { type Dirent, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const SOURCE_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue'];

export interface ListFilesOptions {
  sourceTree: boolean;
  suffixes?: readonly string[];
}

// A link to a folder is an error, because the build follows it (#1112).
function isFileOrLinkToFile(entry: Dirent, path: string, sourceTree: boolean): boolean {
  if (!entry.isSymbolicLink()) return entry.isFile();
  const target = statSync(path, { throwIfNoEntry: false });
  if (target?.isFile()) return true;
  if (sourceTree && !target) return false;
  throw new Error(
    `${path} is a link to ${target ? 'a folder' : 'nothing'}, and links are followed only to files. ` +
      'Replace the link with a copy of what it should point to.',
  );
}

function readEntries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') throw new Error(`${dir} is a file, not a folder. Move it aside or rename it.`, { cause: err });
    if (code === 'EACCES' || code === 'EPERM') {
      throw new Error(`${dir} cannot be read: permission denied. Give your user read access to it.`, { cause: err });
    }
    throw new Error(`${dir} cannot be read (${code ?? String(err)}).`, { cause: err });
  }
}

// Not readdirSync's recursive option: on Node 22 it follows folder links, loops included.
export function listFiles(dir: string, { sourceTree, suffixes }: ListFilesOptions): string[] {
  const skipped = (name: string) => sourceTree && (name === 'node_modules' || name.startsWith('.') || /\.d\.[mc]?ts$/.test(name));
  const wanted = (name: string) => !suffixes || suffixes.some((suffix) => name.endsWith(suffix));
  const files: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readEntries(current)) {
      if (skipped(entry.name)) continue;
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (isFileOrLinkToFile(entry, fullPath, sourceTree) && wanted(entry.name)) files.push(fullPath);
    }
  };
  if (existsSync(dir)) walk(dir);
  return files;
}

export function collectSourceFiles(dir: string, extensions: readonly string[] = SOURCE_EXTENSIONS): string[] {
  return listFiles(dir, { sourceTree: true, suffixes: extensions.map((ext) => `.${ext}`) });
}
