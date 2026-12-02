import type { Rule } from 'eslint';
import { annotatedTypeName, ENGINE_ELEMENT_CLASS_NAMES, collectSubclassNames, isCollectionCall, walk } from './element-types.js';

/**
 * Disallows `===`/`!==` between GameElement instances, and
 * `GameElement[].includes(element)`, in favor of comparing `.id`.
 *
 * Elements may be wrapped in reactive proxies or re-created by
 * clone/restore (snapshots, undo, bot simulation), so two references to the
 * same element are not guaranteed to be `===`; `.id` is stable.
 *
 * Syntactic only, with no type information. An operand counts as an element
 * when its binding (resolved through scope, not by name) has a type
 * annotation naming an engine element class or a same-file class that
 * extends one, or, for `.includes()`, an initializer that is a collection
 * call (`.all()`, `.first()`, `.firstN()`, `.last()`, `.lastN()`). Elements
 * with no same-file evidence are missed, and a same-file type that only
 * shares a GameElement subclass's name may be flagged.
 *
 * Auto-fix: `===`/`!==` is flagged only between two identifiers and is
 * rewritten to compare `.id` on each side. `.includes()` is never auto-fixed.
 */

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: {
      description:
        'Disallow identity comparison (=== / !==, or Array#includes) between GameElement instances; compare `.id` instead. Syntactic-only heuristic (no type info) -- see rule source for documented false-positive/negative bounds.',
      recommended: true,
    },
    messages: {
      identityComparison:
        'Comparing GameElement instances with {{operator}} is unreliable (proxies/clones may break reference equality). Compare `.id` instead, e.g. `{{leftText}}.id {{operator}} {{rightText}}.id`.',
      identityIncludes:
        '`{{arrayText}}.includes({{argText}})` uses === identity, which is unreliable for GameElement instances (proxies/clones). Use `{{arrayText}}.some(el => el.id === {{argText}}.id)` instead.',
    },
    schema: [],
  },

  create(context) {
    let elementTypeNames = new Set<string>();
    // Tracked by declaration node, not name, so same-named variables in different functions are never conflated.
    const elementVarDeclNodes = new Set<object>();
    const elementArrayVarDeclNodes = new Set<object>();

    function resolveDeclNodes(identifierNode: Record<string, unknown>): object[] {
      const sourceCode = context.sourceCode;
      const scope = sourceCode.getScope(identifierNode as unknown as Rule.Node);
      const ref = scope.references.find((r) => (r.identifier as unknown) === identifierNode);
      const variable = ref?.resolved;
      if (!variable) return [];
      return variable.identifiers as unknown as object[];
    }

    function isElementDecl(identifierNode: Record<string, unknown>): boolean {
      return resolveDeclNodes(identifierNode).some((n) => elementVarDeclNodes.has(n));
    }

    function isElementArrayDecl(identifierNode: Record<string, unknown>): boolean {
      return resolveDeclNodes(identifierNode).some((n) => elementArrayVarDeclNodes.has(n));
    }

    return {
      Program(program) {
        elementTypeNames = collectSubclassNames(program, ENGINE_ELEMENT_CLASS_NAMES);

        walk(program, (node) => {
          if (node.type === 'Identifier' && node.typeAnnotation) {
            const { name, isArray } = annotatedTypeName(node.typeAnnotation);
            if (name && elementTypeNames.has(name)) {
              if (isArray) elementArrayVarDeclNodes.add(node);
              else elementVarDeclNodes.add(node);
            }
          }

          if (node.type === 'VariableDeclarator') {
            const id = node.id as { type?: string; name?: string } | undefined;
            if (id?.type === 'Identifier' && id.name && isCollectionCall(node.init as Record<string, unknown> | null | undefined)) {
              elementArrayVarDeclNodes.add(id as unknown as object);
            }
          }
        });
      },

      BinaryExpression(node) {
        if (node.operator !== '===' && node.operator !== '!==') return;

        const left = node.left;
        const right = node.right;
        const isElementLike = (n: typeof left) =>
          n.type === 'Identifier' && isElementDecl(n as unknown as Record<string, unknown>);

        if (!isElementLike(left) || !isElementLike(right)) return;

        const sourceCode = context.sourceCode;
        const leftText = sourceCode.getText(left);
        const rightText = sourceCode.getText(right);

        context.report({
          node,
          messageId: 'identityComparison',
          data: { operator: node.operator, leftText, rightText },
          fix: (fixer) => [
            fixer.replaceText(left, `${leftText}.id`),
            fixer.replaceText(right, `${rightText}.id`),
          ],
        });
      },

      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'includes' &&
          callee.object.type === 'Identifier' &&
          isElementArrayDecl(callee.object as unknown as Record<string, unknown>) &&
          node.arguments.length === 1
        ) {
          const sourceCode = context.sourceCode;
          context.report({
            node,
            messageId: 'identityIncludes',
            data: {
              arrayText: sourceCode.getText(callee.object),
              argText: sourceCode.getText(node.arguments[0]),
            },
          });
        }
      },
    };
  },
};

export default rule;
