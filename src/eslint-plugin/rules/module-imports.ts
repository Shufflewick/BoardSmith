import type { Rule } from 'eslint';

export function moduleImportVisitors(
  check: (name: string, node: Rule.Node) => void,
  onComputed?: (node: Rule.Node) => void,
): Rule.RuleListener {
  const checkName = (name: string, node: Rule.Node) => check(name.replace(/^node:/, ''), node);
  return {
    ImportDeclaration(node) {
      if (typeof node.source.value === 'string') checkName(node.source.value, node);
    },

    ExportNamedDeclaration(node) {
      if (typeof node.source?.value === 'string') checkName(node.source.value, node);
    },

    ExportAllDeclaration(node) {
      if (typeof node.source.value === 'string') checkName(node.source.value, node);
    },

    TSExternalModuleReference(node: Rule.Node & { expression: { type: string; value?: unknown } }) {
      if (node.expression.type === 'Literal' && typeof node.expression.value === 'string') {
        checkName(node.expression.value, node);
      }
    },

    CallExpression(node) {
      const [first] = node.arguments;
      if (
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require' &&
        first?.type === 'Literal' &&
        typeof first.value === 'string'
      ) {
        checkName(first.value, node);
      }
    },

    ImportExpression(node) {
      const source = node.source;
      if (source.type === 'Literal' && typeof source.value === 'string') {
        checkName(source.value, node);
      } else if (source.type === 'TemplateLiteral' && source.expressions.length === 0) {
        checkName(source.quasis[0].value.cooked!, node);
      } else {
        onComputed?.(node);
      }
    },
  };
}
