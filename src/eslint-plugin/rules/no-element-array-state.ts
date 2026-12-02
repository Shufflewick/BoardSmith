import type { Rule } from 'eslint';
import { ENGINE_ELEMENT_CLASS_NAMES, annotatedTypeName, collectSubclassNames, isCollectionCall } from './element-types.js';

/**
 * Disallows storing arrays of GameElement instances as persistent class
 * state outside the element tree, and disallows persisting the result of
 * a collection-returning query (`.all()`, `.first()`, etc.) onto a class
 * property.
 *
 * Rationale: Element arrays stored as plain state go stale the moment an
 * element moves elsewhere in the element tree (a card changes hands, a
 * piece is captured, etc.) -- the stored array does not automatically
 * reflect the new tree shape. The correct pattern is either to query the
 * element tree at point of use (`game.all(...)`, `space.contents()`, ...)
 * or to persist stable element `.id`s and resolve them via the tree when
 * needed. This rule is NOT auto-fixable: the correct rewrite depends on
 * why the array was being stored (id-list vs. re-query), which requires a
 * human decision.
 *
 * SYNTACTIC-ONLY HEURISTIC (no type information: SANDBOX_LINT_CONFIG in
 * cli/lib/sandbox-scan.ts parses without a TypeScript project), like
 * no-element-identity-comparison.ts:
 *
 *   (a) A `class X extends Y` declaration in the same file, where `Y` is
 *       an engine element class (ENGINE_ELEMENT_CLASS_NAMES in
 *       ./element-types.ts) or another known subclass (resolved transitively) --
 *       used to determine which type names are elements.
 *   (b) A `PropertyDefinition` (class field) whose type annotation is an
 *       array of a same-file-known GameElement/subclass type, in any class,
 *       element classes included: an array never owns its elements, so a
 *       Space or Piece subclass keeps them as children in the element tree
 *       instead (docs/common-pitfalls.md §9, #1035) -- flagged as
 *       `elementArrayField`.
 *   (c) An assignment `this.<prop> = <recv>.<method>(...)` (as a plain
 *       `AssignmentExpression`, or as a `PropertyDefinition` initializer)
 *       where `<method>` is a known collection-returning call name
 *       (`all`, `first`, `firstN`, `last`, `lastN`) -- flagged as
 *       `elementArrayAssignment`. This does NOT require type information;
 *       it fires on the shape of the call regardless of the receiver's
 *       declared type, but ONLY when the result is persisted onto `this.*`
 *       (a class property), never for locals, in any class, element
 *       classes included.
 *
 * SCOPE HYGIENE: unlike no-element-identity-comparison.ts,
 * this rule never aggregates matched variables/fields into a file-wide
 * bare-name set -- (b) checks each `PropertyDefinition`'s own type
 * annotation directly, and (c) checks each assignment's own call shape
 * directly. Both are therefore scoped per-declaration/per-site, not
 * per-name, so a same-named variable in a different scope is not flagged.
 *
 * ACCEPTED BOUNDS (documented, not bugs):
 *   - False negatives: a persisted element array with no same-file type
 *     evidence and no recognizable collection-call shape (e.g. an
 *     untyped field assigned from an opaquely-named helper) is NOT
 *     flagged. This is a deliberate scope limit of a syntactic-only rule;
 *     catching those would require full type information.
 *   - False positives: a same-file class/type happening to be named after
 *     a GameElement subclass without actually extending GameElement (or a
 *     shadowing local type of the same name) could be flagged incorrectly.
 *     Considered acceptable risk for an authoring lint.
 *
 * Not auto-fixable: whether the fix is "query at point of use" or "store
 * IDs instead" depends on intent, so this rule reports only.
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

          // (b) GameElement[]-typed field.
          const { name: typeName, isArray } = annotatedTypeName((propDef as { typeAnnotation?: unknown }).typeAnnotation);
          if (isArray && typeName && elementTypeNames.has(typeName)) {
            context.report({
              node: propDef as unknown as Rule.Node,
              messageId: 'elementArrayField',
              data: { typeName },
            });
            continue;
          }

          // (c) PropertyDefinition initializer is a persisted collection call,
          // e.g. `captured = game.all(Piece);` as a class field initializer.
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
