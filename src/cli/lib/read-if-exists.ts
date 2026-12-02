import { promises as fs } from 'node:fs';

// ENOTDIR (a file where a folder on the path should be) counts as absent; any other failure is thrown, never read as missing.
export async function readIfExists<T>(path: string, read: (path: string) => Promise<T>): Promise<T | undefined> {
  try {
    return await read(path);
  } catch (error) {
    return absentOrThrow(path, error);
  }
}

export function readIfExistsSync<T>(path: string, read: (path: string) => T): T | undefined {
  try {
    return read(path);
  } catch (error) {
    return absentOrThrow(path, error);
  }
}

export async function pathExists(path: string): Promise<boolean> {
  return (await readIfExists(path, fs.stat)) !== undefined;
}

export async function isFile(path: string): Promise<boolean> {
  return (await readIfExists(path, fs.stat))?.isFile() ?? false;
}

function absentOrThrow(path: string, error: unknown): undefined {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
  throw new Error(`Could not read ${path} (${code ?? message}). Check that you can read it, then run the command again.`, {
    cause: error,
  });
}

export async function readListedText(path: string): Promise<string | undefined> {
  const buffer = await readIfExists(path, async (file) => ((await fs.stat(file)).isFile() ? fs.readFile(file) : undefined));
  return buffer === undefined || buffer.includes(0) ? undefined : buffer.toString('utf-8');
}
