// Match references the scope manager resolved to the global scope, not call shapes, so aliases count and a game's own deck.fetch() does not (#737, #38).
import type { Rule, Scope, SourceCode } from 'eslint';
import { staticName } from './element-types.js';

// AST types come through eslint's own typings: 'estree' is not a package boardsmith declares (#380).
type Identifier = Scope.Reference['identifier'];
type MemberExpression = Extract<Rule.Node, { type: 'MemberExpression' }>;

type GlobalRead = (Identifier | MemberExpression) & Rule.NodeParentExtension;

const GLOBAL_RECEIVERS: ReadonlySet<string> = new Set(['window', 'globalThis', 'self', 'global']);

function isTypeOnly(reference: Scope.Reference): boolean {
  // typescript-eslint flags type references, but counts `typeof x` inside a type as a value read.
  if ((reference as { isTypeReference?: boolean }).isTypeReference) return true;
  for (let n: Rule.Node | null = (reference.identifier as Rule.Node).parent; n; n = n.parent) {
    if ((n.type as string) === 'TSTypeQuery') return true;
  }
  return false;
}

export function forEachGlobalReference(
  sourceCode: SourceCode,
  names: ReadonlySet<string>,
  visit: (name: string, node: GlobalRead) => void,
): void {
  const globalScope = sourceCode.scopeManager.globalScope!;
  const references = [
    ...globalScope.through,
    ...globalScope.variables.filter((v) => v.defs.length === 0).flatMap((v) => v.references),
  ];
  for (const reference of references) {
    if (isTypeOnly(reference)) continue;
    const node = reference.identifier as Identifier & Rule.NodeParentExtension;
    if (names.has(node.name)) {
      visit(node.name, node);
    } else if (GLOBAL_RECEIVERS.has(node.name)) {
      const parent = node.parent;
      if (parent.type === 'MemberExpression' && parent.object === node) {
        const name = staticName(parent.property, parent.computed);
        if (name !== undefined && names.has(name)) visit(name, parent as GlobalRead);
      }
    }
  }
}

export function readsProperty(node: GlobalRead, property: string): boolean {
  const parent = node.parent;
  if (parent.type === 'MemberExpression' && parent.object === node) {
    return staticName(parent.property, parent.computed) === property;
  }
  if (parent.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'ObjectPattern') {
    return parent.id.properties.some(
      (p) => p.type === 'Property' && staticName(p.key, p.computed) === property,
    );
  }
  return false;
}
