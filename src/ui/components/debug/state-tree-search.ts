// Returns paths, not a pruned copy: a pruned array would misreport its length and shift indices.
import { formatValue, isExpandable } from './debug-format.js';

export interface StateTreeSearch {
  visiblePaths: Set<string> | null;
  expandedPaths: Set<string>;
  matchCount: number;
}

function rowMatches(key: string, value: unknown, lowerQuery: string): boolean {
  if (key.toLowerCase().includes(lowerQuery)) return true;
  // Only leaves are compared by value: an object's summary is `{3 keys}`, which would match stray terms like "keys".
  if (isExpandable(value)) return false;
  return formatValue(value).toLowerCase().includes(lowerQuery);
}

export function searchStateTree(
  root: unknown,
  query: string,
  rootPath: string = 'root',
): StateTreeSearch {
  const lowerQuery = query.trim().toLowerCase();
  const visiblePaths = new Set<string>();
  const expandedPaths = new Set<string>();
  let matchCount = 0;

  if (!lowerQuery) {
    return { visiblePaths: null, expandedPaths, matchCount: 0 };
  }
  if (!isExpandable(root)) {
    return { visiblePaths, expandedPaths, matchCount: 0 };
  }

  // Seen-tracking is per branch, so a repeated sibling is still searched and only a real cycle is cut.
  const keepWholeSubtree = (value: unknown, path: string, seen: Set<object>): void => {
    visiblePaths.add(path);
    if (!isExpandable(value) || seen.has(value as object)) return;
    expandedPaths.add(path);
    const branch = new Set(seen).add(value as object);
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      keepWholeSubtree(child, `${path}.${key}`, branch);
    }
  };

  const walk = (key: string, value: unknown, path: string, seen: Set<object>): boolean => {
    if (rowMatches(key, value, lowerQuery)) {
      matchCount++;
      keepWholeSubtree(value, path, seen);
      return true;
    }

    if (!isExpandable(value) || seen.has(value as object)) return false;

    const branch = new Set(seen).add(value as object);
    let descendantMatched = false;
    for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
      if (walk(childKey, child, `${path}.${childKey}`, branch)) descendantMatched = true;
    }

    if (descendantMatched) {
      visiblePaths.add(path);
      expandedPaths.add(path);
    }
    return descendantMatched;
  };

  const seen = new Set<object>([root as object]);
  let anyMatched = false;
  for (const [key, value] of Object.entries(root as Record<string, unknown>)) {
    if (walk(key, value, `${rootPath}.${key}`, seen)) anyMatched = true;
  }
  if (anyMatched) expandedPaths.add(rootPath);

  return { visiblePaths, expandedPaths, matchCount };
}
