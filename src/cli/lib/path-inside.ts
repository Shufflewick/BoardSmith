import { parse, resolve, sep } from 'node:path';

// A drive letter or UNC share names the same root in either case; every name below it is compared as given.
function segments(path: string): string[] {
  const full = resolve(path);
  const { root } = parse(full);
  return [root.toUpperCase(), ...full.slice(root.length).split(sep).filter(Boolean)];
}

// Exact names on every platform: win32's path.relative folds case, which would skip or trust SRC/ as src/ (#1053).
export function isSameOrInside(folder: string, path: string): boolean {
  const outer = segments(folder);
  const inner = segments(path);
  return outer.length <= inner.length && outer.every((name, i) => name === inner[i]);
}

// A case-insensitive disk may fold a non-ASCII name (ſrc to src), so a non-ASCII segment counts as a match (#841, #1053).
export function mayBeSameOrInside(folder: string, candidate: string): boolean {
  const outer = segments(folder);
  const inner = segments(candidate);
  return (
    outer.length <= inner.length &&
    outer.every((name, i) => name.toLowerCase() === inner[i].toLowerCase() || /[^\x00-\x7f]/.test(inner[i]))
  );
}
