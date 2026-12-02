import { isAbsolute, relative, resolve, sep } from 'node:path';

export function isSameOrInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

// A case-insensitive disk may fold a non-ASCII name (ſrc to src), so a non-ASCII segment counts as a match (#841, #1053).
export function mayBeSameOrInside(folder: string, candidate: string): boolean {
  const outer = resolve(folder).split(sep).filter(Boolean);
  const inner = resolve(candidate).split(sep).filter(Boolean);
  return (
    outer.length <= inner.length &&
    outer.every((name, i) => name.toLowerCase() === inner[i].toLowerCase() || /[^\x00-\x7f]/.test(inner[i]))
  );
}
