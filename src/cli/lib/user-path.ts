import { homedir } from 'node:os';
import { resolve } from 'node:path';

// Never join(base, userPath): join grafts an absolute path onto base, which wrote --out-dir inside the repo (#239).
export function resolveUserPath(base: string, userPath: string): string {
  if (userPath.trim() === '') {
    throw new Error('Path is empty. Pass the directory or file the command should use.');
  }

  // A quoted argument or a config value arrives with ~ unexpanded; ~cache is a real name and left alone.
  const expanded = userPath === '~' || userPath.startsWith('~/')
    ? homedir() + userPath.slice(1)
    : userPath;

  return resolve(base, expanded);
}

export function projectDirOption(project: string | undefined): string {
  return project === undefined ? process.cwd() : resolveUserPath(process.cwd(), project);
}
