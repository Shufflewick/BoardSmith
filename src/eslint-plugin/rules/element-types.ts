const COLLECTION_CALL_NAMES = new Set(['all', 'first', 'firstN', 'last', 'lastN']);

export function isCollectionCall(node: Record<string, unknown> | null | undefined): boolean {
  if (!node || node.type !== 'CallExpression') return false;
  const callee = node.callee as { type?: string; property?: { type?: string; name: string } } | undefined;
  return (
    callee?.type === 'MemberExpression' &&
    callee.property?.type === 'Identifier' &&
    COLLECTION_CALL_NAMES.has(callee.property.name)
  );
}

// Must list every element class the engine exports; element-types.test.ts fails when the two drift (#872).
export const ENGINE_ELEMENT_CLASS_NAMES: readonly string[] = [
  'GameElement', 'Space', 'Piece', 'Card', 'Hand', 'Deck', 'Die', 'DicePool',
  'Grid', 'GridCell', 'HexGrid', 'HexCell', 'Game', 'Player',
];

function typeReferenceName(node: Record<string, unknown> | undefined): string | undefined {
  if (node?.type !== 'TSTypeReference') return undefined;
  const typeName = node.typeName as { type?: string; name?: string } | undefined;
  return typeName?.type === 'Identifier' ? typeName.name : undefined;
}

export function staticName(key: unknown, computed: unknown): string | undefined {
  const node = key as { type?: string; name?: string; value?: unknown } | undefined;
  if (node?.type === 'Identifier' && !computed) return node.name;
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  return undefined;
}

export function annotatedTypeName(typeAnnotationWrapper: unknown): { name: string | undefined; isArray: boolean } {
  const ta = (typeAnnotationWrapper as { typeAnnotation?: Record<string, unknown> } | undefined)?.typeAnnotation;
  if (ta?.type === 'TSArrayType') {
    return { name: typeReferenceName(ta.elementType as Record<string, unknown> | undefined), isArray: true };
  }
  return { name: typeReferenceName(ta), isArray: false };
}

export function walk(node: unknown, visit: (n: Record<string, unknown>) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.type === 'string') {
    visit(obj);
  }
  for (const key of Object.keys(obj)) {
    if (key === 'parent') continue;
    const value = obj[key];
    if (value && typeof value === 'object') {
      walk(value, visit);
    }
  }
}

function boardsmithLocalNames(node: Record<string, unknown>, roots: readonly string[]): string[] {
  const source = String((node.source as { value?: unknown }).value);
  if (source !== 'boardsmith' && !source.startsWith('boardsmith/')) return [];
  return (node.specifiers as { type: string; imported?: { name?: string }; local: { name: string } }[])
    .filter((spec) => spec.type === 'ImportSpecifier' && roots.includes(spec.imported?.name ?? ''))
    .map((spec) => spec.local.name);
}

export function superClassName(classNode: Record<string, unknown>): string | undefined {
  const superClass = classNode.superClass as { type?: string; name?: string } | null | undefined;
  return superClass?.type === 'Identifier' ? superClass.name : undefined;
}

function namedClass(node: Record<string, unknown>): { name: string; superName: string | undefined } | undefined {
  const id = node.id as { type?: string; name?: string } | null | undefined;
  if (!id?.name) return undefined;
  if (node.type === 'ClassDeclaration') return { name: id.name, superName: superClassName(node) };
  const init = node.init as Record<string, unknown> | null | undefined;
  if (node.type === 'VariableDeclarator' && id.type === 'Identifier' && init?.type === 'ClassExpression') {
    return { name: id.name, superName: superClassName(init) };
  }
  return undefined;
}

export function collectSubclassNames(program: unknown, roots: readonly string[]): Set<string> {
  const names = new Set<string>(roots);
  const classDecls: { name: string; superName: string | undefined }[] = [];
  walk(program, (node) => {
    if (node.type === 'ImportDeclaration') {
      for (const local of boardsmithLocalNames(node, roots)) names.add(local);
      return;
    }
    const decl = namedClass(node);
    if (decl) classDecls.push(decl);
  });

  let changed = true;
  while (changed) {
    changed = false;
    for (const decl of classDecls) {
      if (decl.superName && names.has(decl.superName) && !names.has(decl.name)) {
        names.add(decl.name);
        changed = true;
      }
    }
  }
  return names;
}
