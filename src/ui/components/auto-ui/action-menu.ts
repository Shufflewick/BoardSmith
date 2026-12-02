// Pure and import-free on purpose: a group is navigation, so nothing here can reach a controller or submit an action (#228).

export interface MenuItem {
  readonly group?: readonly string[];
  readonly order?: number;
}

interface ActionMenuLeaf<A extends MenuItem> {
  readonly kind: 'item';
  readonly item: A;
}

export interface ActionMenuGroup<A extends MenuItem> {
  readonly kind: 'group';
  readonly label: string;
  readonly path: readonly string[];
  readonly children: readonly ActionMenuNode<A>[];
}

export type ActionMenuNode<A extends MenuItem> = ActionMenuLeaf<A> | ActionMenuGroup<A>;

interface ActionMenuLevel<A extends MenuItem> {
  readonly group: ActionMenuGroup<A> | null;
  readonly nodes: readonly ActionMenuNode<A>[];
}

const sortKeyOf = <A extends MenuItem>(item: A): number => item.order ?? 0;

interface Building<A extends MenuItem> {
  readonly label: string;
  readonly path: readonly string[];
  readonly children: Slot<A>[];
  readonly groups: Map<string, Building<A>>;
}

interface Slot<A extends MenuItem> {
  readonly arrival: number;
  sortKey: number;
  readonly node: ActionMenuLeaf<A> | Building<A>;
}

const isBuilding = <A extends MenuItem>(
  node: ActionMenuLeaf<A> | Building<A>,
): node is Building<A> => !('kind' in node);

function newLevel<A extends MenuItem>(label: string, path: readonly string[]): Building<A> {
  return { label, path, children: [], groups: new Map() };
}

function levelFor<A extends MenuItem>(
  root: Building<A>,
  path: readonly string[],
  sortKey: number,
  arrival: number,
): Building<A> {
  let at = root;
  for (const label of path) {
    const existing = at.groups.get(label);
    if (existing) {
      const slot = at.children.find((child) => child.node === existing)!;
      slot.sortKey = Math.min(slot.sortKey, sortKey);
      at = existing;
      continue;
    }
    const made = newLevel<A>(label, [...at.path, label]);
    at.groups.set(label, made);
    at.children.push({ arrival, sortKey, node: made });
    at = made;
  }
  return at;
}

function freeze<A extends MenuItem>(level: Building<A>): readonly ActionMenuNode<A>[] {
  const ordered = [...level.children].sort(
    (a, b) => a.sortKey - b.sortKey || a.arrival - b.arrival,
  );
  return ordered.map((slot) => (isBuilding(slot.node)
    ? {
      kind: 'group' as const,
      label: slot.node.label,
      path: slot.node.path,
      children: freeze(slot.node),
    }
    : slot.node));
}

export function buildActionMenu<A extends MenuItem>(
  items: readonly A[],
): readonly ActionMenuNode<A>[] {
  const root = newLevel<A>('', []);
  items.forEach((item, arrival) => {
    const sortKey = sortKeyOf(item);
    const level = levelFor(root, item.group ?? [], sortKey, arrival);
    level.children.push({ arrival, sortKey, node: { kind: 'item', item } });
  });
  return freeze(root);
}

function groupAt<A extends MenuItem>(
  nodes: readonly ActionMenuNode<A>[],
  path: readonly string[],
): ActionMenuGroup<A> | null {
  let level = nodes;
  let group: ActionMenuGroup<A> | null = null;
  for (const label of path) {
    const found = level.find(
      (node): node is ActionMenuGroup<A> => node.kind === 'group' && node.label === label,
    );
    if (!found) return null;
    group = found;
    level = found.children;
  }
  return group;
}

export function resolveMenuPath<A extends MenuItem>(
  nodes: readonly ActionMenuNode<A>[],
  requested: readonly string[],
): readonly string[] {
  for (let depth = requested.length; depth > 0; depth -= 1) {
    const prefix = requested.slice(0, depth);
    if (groupAt(nodes, prefix)) return prefix;
  }
  return [];
}

export function menuLevelAt<A extends MenuItem>(
  nodes: readonly ActionMenuNode<A>[],
  path: readonly string[],
): ActionMenuLevel<A> {
  const group = groupAt(nodes, resolveMenuPath(nodes, path));
  return { group, nodes: group ? group.children : nodes };
}

export function drawnAs<A extends MenuItem>(
  node: ActionMenuNode<A>,
  canPromote: (item: A) => boolean,
): ActionMenuNode<A> {
  if (node.kind !== 'group' || node.children.length !== 1) return node;
  const [only] = node.children;
  if (only.kind === 'group') return drawnAs(only, canPromote);
  return canPromote(only.item) ? only : node;
}

function topPath<A extends MenuItem>(nodes: readonly ActionMenuNode<A>[], canPromote: (item: A) => boolean): readonly string[] {
  const only = nodes.length === 1 ? drawnAs(nodes[0]!, canPromote) : undefined;
  return only?.kind === 'group' && only.children.length > 1 ? only.path : [];
}

const leadsTo = (path: readonly string[], to: readonly string[]) => path.length <= to.length && path.every((label, i) => to[i] === label);

export function drawnLevelAt<A extends MenuItem>(
  nodes: readonly ActionMenuNode<A>[],
  path: readonly string[],
  canPromote: (item: A) => boolean,
): ActionMenuLevel<A> {
  const top = topPath(nodes, canPromote);
  const level = menuLevelAt(nodes, path);
  return leadsTo(level.group?.path ?? [], top) ? { group: null, nodes: menuLevelAt(nodes, top).nodes } : level;
}

export function actionCount<A extends MenuItem>(group: ActionMenuGroup<A>): number {
  return group.children.reduce((sum, child) => sum + (child.kind === 'group' ? actionCount(child) : 1), 0);
}

export function levelShowing<A extends MenuItem>(
  nodes: readonly ActionMenuNode<A>[],
  path: readonly string[],
  standing: readonly string[],
  canPromote: (item: A) => boolean,
): readonly string[] {
  const top = topPath(nodes, canPromote);
  const resolved = resolveMenuPath(nodes, path);
  for (let depth = resolved.length; depth > top.length; depth -= 1) {
    const prefix = resolved.slice(0, depth);
    if (prefix.join('\u0000') === standing.join('\u0000')) return prefix;
    const group = groupAt(nodes, prefix)!;
    if (drawnAs(group, canPromote) === group) return prefix;
  }
  return top;
}

export function levelButtons<A extends MenuItem>(
  nodes: readonly ActionMenuNode<A>[],
  canPromote: (item: A) => boolean,
  path: readonly string[] = [],
): { readonly path: readonly string[]; readonly buttons: readonly A[] }[] {
  const drawn = nodes.map((node) => drawnAs(node, canPromote));
  return [
    { path, buttons: drawn.flatMap((node) => (node.kind === 'item' ? [node.item] : [])) },
    ...drawn.flatMap((node) => (node.kind === 'group' ? levelButtons(node.children, canPromote, node.path) : [])),
  ];
}

export function levelHolding<A extends MenuItem>(
  nodes: readonly ActionMenuNode<A>[],
  match: (item: A) => boolean,
  path: readonly string[] = [],
): readonly string[] | undefined {
  for (const node of nodes) {
    if (node.kind === 'item' && match(node.item)) return path;
  }
  for (const node of nodes) {
    const found = node.kind === 'group' ? levelHolding(node.children, match, node.path) : undefined;
    if (found) return found;
  }
  return undefined;
}
