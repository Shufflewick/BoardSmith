import { ref, type Ref } from 'vue';

const ROOT = 'root';

export interface StateTree {
  expandedPaths: Ref<Set<string>>;
  isNodeExpanded: (path: string) => boolean;
  toggleExpand: (path: string) => void;
  expandAll: (value: unknown) => void;
  collapseAll: () => void;
}

export function useStateTree(): StateTree {
  const expandedPaths = ref<Set<string>>(new Set([ROOT]));

  function isNodeExpanded(path: string): boolean {
    return expandedPaths.value.has(path);
  }

  function toggleExpand(path: string): void {
    const next = new Set(expandedPaths.value);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    // A new Set, because mutating the old one in place does not re-render rows that were handed it as a prop.
    expandedPaths.value = next;
  }

  function expandAll(value: unknown): void {
    const paths = new Set<string>([ROOT]);
    function traverse(node: unknown, path: string): void {
      if (!node || typeof node !== 'object') return;
      paths.add(path);
      for (const key in node as Record<string, unknown>) {
        traverse((node as Record<string, unknown>)[key], `${path}.${key}`);
      }
    }
    traverse(value, ROOT);
    expandedPaths.value = paths;
  }

  function collapseAll(): void {
    expandedPaths.value = new Set([ROOT]);
  }

  return { expandedPaths, isNodeExpanded, toggleExpand, expandAll, collapseAll };
}
