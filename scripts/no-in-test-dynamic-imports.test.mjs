import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { trackedTestFiles } from './tracked-tests.test-helper.mjs';

const REASON = /^\/\/\s*Dynamic import:\s*\S/;

function hasReason(sourceFile, statement) {
  const text = sourceFile.getFullText();
  return (ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []).some((range) =>
    REASON.test(text.slice(range.pos, range.end)),
  );
}

function statementAndPredecessors(node) {
  let statement = node;
  let leftFunction = false;
  while (statement.parent && !('statements' in statement.parent)) {
    leftFunction ||= ts.isFunctionLike(statement.parent);
    statement = statement.parent;
  }
  if (leftFunction) return [statement];
  const siblings = statement.parent.statements;
  return siblings.slice(0, siblings.indexOf(statement) + 1);
}

function unexplainedDynamicImports(path, source) {
  if (!source.includes('import(')) return [];
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  );
  const findings = [];
  const visit = (node, insideFunction) => {
    if (
      insideFunction
      && ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && !statementAndPredecessors(node).some((statement) => hasReason(sourceFile, statement))
    ) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      findings.push({ line: line + 1, text: source.split('\n')[line].trim() });
    }
    ts.forEachChild(node, (child) => visit(child, insideFunction || ts.isFunctionLike(node)));
  };
  visit(sourceFile, false);
  return findings;
}

describe('unexplainedDynamicImports', () => {
  it('finds an import() in a test body', () => {
    const source = [
      "it('loads', async () => {",
      "  const { thing } = await import('./thing.js');",
      '});',
    ].join('\n');
    expect(unexplainedDynamicImports('a.test.ts', source)).toEqual([
      { line: 2, text: "const { thing } = await import('./thing.js');" },
    ]);
  });

  it('finds an import() in a helper a test calls', () => {
    const source = "async function load() { return import('./thing.js'); }";
    expect(unexplainedDynamicImports('a.test.mjs', source)).toHaveLength(1);
  });

  it('leaves a top-level import() alone, because it runs while the file is collected', () => {
    expect(unexplainedDynamicImports('a.test.ts', "const { thing } = await import('./thing.js');")).toEqual([]);
  });

  it('accepts one that says why, and the reason covers the rest of its block', () => {
    const source = [
      "it('loads fresh', async () => {",
      '  vi.resetModules();',
      '  // Dynamic import: after vi.resetModules(), so both load fresh.',
      "  const registry = await import('./registry.js');",
      "  await import('./index.js');",
      '});',
    ].join('\n');
    expect(unexplainedDynamicImports('a.test.ts', source)).toEqual([]);
  });

  it('does not let a reason in one test cover another', () => {
    const source = [
      "it('one', async () => {",
      '  // Dynamic import: the import is what is under test.',
      "  await import('./a.js');",
      '});',
      "it('two', async () => {",
      "  await import('./b.js');",
      '});',
    ].join('\n');
    expect(unexplainedDynamicImports('a.test.ts', source)).toEqual([{ line: 6, text: "await import('./b.js');" }]);
  });

  it('does not let an earlier top-level reason cover an import in a braceless arrow (#921)', () => {
    const source = [
      '// Dynamic import: after the stub above, so it loads the stub.',
      "const early = await import('./early.js');",
      "it('one', () => import('./heavy.js'));",
    ].join('\n');
    expect(unexplainedDynamicImports('a.test.ts', source)).toEqual([
      { line: 3, text: "it('one', () => import('./heavy.js'));" },
    ]);
  });

  it('accepts a reason directly above the statement holding a braceless arrow import (#921)', () => {
    const source = ['// Dynamic import: the import is what is under test.', "it('one', () => import('./heavy.js'));"].join(
      '\n',
    );
    expect(unexplainedDynamicImports('a.test.ts', source)).toEqual([]);
  });

  it('does not count a comment that gives no reason', () => {
    const source = ["it('x', async () => {", '  // Dynamic import:', "  await import('./a.js');", '});'].join('\n');
    expect(unexplainedDynamicImports('a.test.ts', source)).toHaveLength(1);
  });

  it('ignores import( inside a string and a typeof import() type', () => {
    const source = [
      "it('x', async () => {",
      "  const code = `const mod = await import('node:fs');`;",
      "  const actual = await vi.importActual<typeof import('./a.js')>('./a.js');",
      '});',
    ].join('\n');
    expect(unexplainedDynamicImports('a.test.ts', source)).toEqual([]);
  });
});

// Slow on a busy machine, so it runs at collection, where no test timeout applies (#1422).
const findings = trackedTestFiles(['src', 'docs', 'scripts']).flatMap(({ path, text }) =>
  unexplainedDynamicImports(path, text).map(
    ({ line, text }) => `${path}:${line}  ${text}`,
  ),
);

describe('the test suite (#365)', () => {
  it('loads no module inside a function without saying why', () => {
    expect(
      findings,
      'These tests load a module inside a function, so the first load counts against a test '
        + 'timeout and fails on a busy machine. Import it at the top of the file (a static import, '
        + 'or a top-level `await import()` when it must follow a stub). If the load has to happen '
        + 'there, put `// Dynamic import: <why>` directly above the statement.',
    ).toEqual([]);
  });
});
