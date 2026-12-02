import type { Rule } from 'eslint';
import { ENGINE_ELEMENT_CLASS_NAMES, annotatedTypeName, collectSubclassNames, isCollectionCall } from './element-types.js';

/**
 * Disallows storing arrays of GameElement instances as class state, and
 * persisting the result of a collection query (`.all()`, `.first()`,
 * `.firstN()`, `.last()`, `.lastN()`) onto a class property.
 *
 * A stored element array goes stale the moment an element moves in the
 * element tree. Query the tree at point of use, or store element `.id`s and
 * resolve them when needed. An element class keeps elements as children in
 * the tree instead (docs/common-pitfalls.md §9).
 *
 * Syntactic only, with no type information: it flags a class field typed as
 * an array of an element class known in the same file (one that extends an
 * engine element class, directly or through another known subclass), and an
 * assignment of a collection call to `this.<prop>`, never to a local. An
 * element array with no same-file evidence is missed, and a same-file type
 * that only shares a GameElement subclass's name may be flagged.
 *
 * Not auto-fixable: whether to re-query or store ids depends on intent.
 */

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow storing GameElement arrays as persistent class state, and disallow persisting game.all()/first()/etc. query results onto a class property. Query the element tree at point of use, or store element IDs instead. Syntactic-only heuristic (no type info) -- see rule source for documented false-positive/negative bounds.',
      recommended: true,
    },
    messages: {
      elementArrayField:
        'Storing `{{typeName}}[]` as a class field goes stale when elements move in the tree, because an array does not own its elements. Keep them as children in the element tree instead: move each into a Space with `putInto()` and query that Space at point of use (e.g. `zone.all({{typeName}})`), or store element IDs.',
      elementArrayAssignment:
        'Persisting the result of `{{methodName}}(...)` onto `this.{{propName}}` goes stale when elements move in the tree. Query the element tree at point of use instead of caching the result on a class property.',
    },
    schema: [],
  },

  create(context) {
    let elementTypeNames = new Set<string>();

    return {
      Program(program) {
        elementTypeNames = collectSubclassNames(program, ENGINE_ELEMENT_CLASS_NAMES);
      },

      'ClassDeclaration, ClassExpression'(node: Rule.Node) {
        const classNode = node as unknown as Record<string, unknown>;
        const body = (classNode.body as { body?: unknown[] }).body ?? [];
        for (const member of body) {
          const propDef = member as Record<string, unknown>;
          if (propDef.type !== 'PropertyDefinition') continue;

          const { name: typeName, isArray } = annotatedTypeName((propDef as { typeAnnotation?: unknown }).typeAnnotation);
          if (isArray && typeName && elementTypeNames.has(typeName)) {
            context.report({
              node: propDef as unknown as Rule.Node,
              messageId: 'elementArrayField',
              data: { typeName },
            });
            continue;
          }

          const value = propDef.value as Record<string, unknown> | null | undefined;
          if (isCollectionCall(value)) {
            const callee = value!.callee as { property?: { name?: string } };
            const key = propDef.key as { name?: string } | undefined;
            context.report({
              node: propDef as unknown as Rule.Node,
              messageId: 'elementArrayAssignment',
              data: {
                methodName: callee.property?.name ?? '',
                propName: key?.name ?? '',
              },
            });
          }
        }
      },

      AssignmentExpression(node) {
        if (node.operator !== '=') return;
        const left = node.left;
        if (left.type !== 'MemberExpression' || left.object.type !== 'ThisExpression') return;

        const right = node.right as unknown as Record<string, unknown>;
        if (!isCollectionCall(right)) return;

        const callee = (right.callee as { property?: { name?: string } }).property;
        const propKey = left.property;

        context.report({
          node: node as unknown as Rule.Node,
          messageId: 'elementArrayAssignment',
          data: {
            methodName: callee?.name ?? '',
            propName: propKey.type === 'Identifier' ? propKey.name : '',
          },
        });
      },
    };
  },
};

export default rule;
