import { relative, sep } from 'node:path';

// BoardSmith, git and import specifiers name a file with /, whatever the platform's separator.
export function toPosix(path: string): string {
  return path.split(sep).join('/');
}

export function posixRelative(from: string, to: string): string {
  return toPosix(relative(from, to));
}
