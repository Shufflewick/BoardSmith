import type { Rule } from 'eslint';
import { forEachGlobalReference } from './global-receiver.js';
import { staticName } from './element-types.js';

const WHOLE_NUMBER_MATH = new Set(['abs', 'ceil', 'floor', 'max', 'min', 'round', 'sign', 'trunc', 'imul', 'clz32']);
const ROUNDING = new Set(['ceil', 'floor', 'round', 'trunc']);
const FRACTION_NUMBER_MEMBERS = new Set(['EPSILON', 'MIN_VALUE']);

/**
 * Real-time game rules use whole numbers only (integers, or fixed point such as 150 units
 * for 1.5 cells), so every browser running the same steps computes exactly the same state.
 * Flags fractional literals, division whose result is not rounded straight away, `**`,
 * Math members that can give a fraction or differ between browsers, and parseFloat.
 */
const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Allow only whole-number math in real-time game rules',
      recommended: true,
    },
    messages: {
      fraction:
        'Real-time game rules use whole numbers only, so every browser computes the same state. ' +
        'Scale the value to a whole number (fixed point: 1.5 cells as 150 units).',
      division:
        '`/` can give a fraction, and real-time game rules use whole numbers only. ' +
        'Round it straight away: Math.trunc(a / b) or Math.floor(a / b).',
      power:
        '`**` is computed approximately and can differ between browsers. Multiply instead, or use a lookup table.',
      mathMember:
        'Math.{{name}} can give a fraction or differ between browsers. Real-time game rules may use only ' +
        'Math.abs, ceil, floor, max, min, round, sign, trunc, imul and clz32; use a lookup table for trigonometry and roots.',
      mathAlias:
        'Real-time game rules may use Math only as Math.<name> or a named destructure, so this rule can check ' +
        'that each member keeps to whole numbers. Write Math.floor(...) and the like directly.',
      numberMember: 'Number.{{name}} is a fraction, and real-time game rules use whole numbers only.',
      parseFloat: 'parseFloat gives fractions, and real-time game rules use whole numbers only. Use parseInt(text, 10).',
    },
    schema: [],
  },

  create(context) {
    const divisions: Rule.Node[] = [];

    return {
      Literal(node) {
        if (typeof node.value !== 'number' || Number.isInteger(node.value)) return;
        const outer = node.parent.type === 'UnaryExpression' ? node.parent.parent : node.parent;
        // A literal type such as `type Half = 0.5` never runs.
        if ((outer?.type as string) === 'TSLiteralType') return;
        context.report({ node, messageId: 'fraction' });
      },
      BinaryExpression(node) {
        if (node.operator === '/') divisions.push(node);
        if (node.operator === '**') context.report({ node, messageId: 'power' });
      },
      AssignmentExpression(node) {
        if (node.operator === '/=') context.report({ node, messageId: 'division' });
        if (node.operator === '**=') context.report({ node, messageId: 'power' });
      },
      'Program:exit'() {
        const rounded = new Set<unknown>();
        forEachGlobalReference(context.sourceCode, new Set(['Math', 'Number', 'parseFloat']), (name, node) => {
          if (name === 'parseFloat') {
            context.report({ node, messageId: 'parseFloat' });
            return;
          }
          const parent = node.parent;
          // undefined marks a read the rule cannot name: an alias, a computed key or a rest element.
          const members =
            parent.type === 'MemberExpression' && parent.object === node
              ? [{ member: staticName(parent.property, parent.computed), at: parent }]
              : parent.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'ObjectPattern'
                ? parent.id.properties.map((p) => ({ member: p.type === 'Property' ? staticName(p.key, p.computed) : undefined, at: p }))
                : [{ member: undefined, at: node }];
          for (const { member, at } of members) {
            if (name === 'Number') {
              if (member === 'parseFloat') context.report({ node: at, messageId: 'parseFloat' });
              if (member !== undefined && FRACTION_NUMBER_MEMBERS.has(member)) {
                context.report({ node: at, messageId: 'numberMember', data: { name: member } });
              }
            } else if (member === undefined) {
              context.report({ node: at, messageId: 'mathAlias' });
            } else if (!WHOLE_NUMBER_MATH.has(member) && member !== 'random') {
              // Math.random is no-nondeterministic's to report.
              context.report({ node: at, messageId: 'mathMember', data: { name: member } });
            }
          }
          if (parent.type !== 'MemberExpression' || !ROUNDING.has(staticName(parent.property, parent.computed) ?? '')) return;
          const call = parent.parent as Rule.Node;
          if (call.type === 'CallExpression' && call.callee === parent && call.arguments.length === 1) {
            rounded.add(call.arguments[0]);
          }
        });
        for (const division of divisions) {
          if (!rounded.has(division)) context.report({ node: division, messageId: 'division' });
        }
      },
    };
  },
};

export default rule;
