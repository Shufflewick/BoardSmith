import type { Rule } from 'eslint';

// Syntactic only: SANDBOX_LINT_CONFIG parses without a TypeScript project, so this rule has no type information (#161).

const MIN_DISPATCH_BRANCHES = 2;

interface AstNode {
  type: string;
  [key: string]: unknown;
}

function endsInContinue(statement: AstNode | undefined | null): boolean {
  if (!statement) return false;
  if (statement.type === 'ContinueStatement') return true;
  if (statement.type === 'BlockStatement') {
    const body = (statement.body as AstNode[] | undefined) ?? [];
    return endsInContinue(body[body.length - 1]);
  }
  return false;
}

function isDispatchBranch(statement: AstNode | undefined): boolean {
  if (!statement || statement.type !== 'IfStatement') return false;
  if (statement.alternate) return false;
  return endsInContinue(statement.consequent as AstNode);
}

function checkLoop(context: Rule.RuleContext, loop: AstNode): void {
  const body = loop.body as AstNode | undefined;
  if (!body || body.type !== 'BlockStatement') return;

  const statements = (body.body as AstNode[] | undefined) ?? [];
  let index = statements.length - 1;
  let branches = 0;
  while (index >= 0 && isDispatchBranch(statements[index])) {
    branches += 1;
    index -= 1;
  }

  if (branches < MIN_DISPATCH_BRANCHES) return;

  context.report({
    node: statements[statements.length - branches] as unknown as Rule.Node,
    messageId: 'silentFallthrough',
    data: { branches: String(branches) },
  });
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow a per-item dispatch written as a chain of `if (...) { ...; continue; }` with nothing after it. An item matching no branch produces no outcome at all -- no refusal, no error, no record -- and no test fails. Use a switch returning an outcome (which TypeScript can prove exhaustive) or add an else that records one.',
      recommended: true,
    },
    messages: {
      silentFallthrough:
        'This dispatch has {{branches}} `if (...) continue` branches and nothing after them, so an item matching none of them produces no outcome at all -- it is announced and then silently does nothing. Make it a `switch` returning an outcome (TypeScript then proves it exhaustive), or add a final `else` that records what happened.',
    },
    schema: [],
  },

  create(context) {
    const check = (node: Rule.Node): void => checkLoop(context, node as unknown as AstNode);
    return {
      ForStatement: check,
      ForOfStatement: check,
      ForInStatement: check,
      WhileStatement: check,
      DoWhileStatement: check,
    };
  },
};

export default rule;
