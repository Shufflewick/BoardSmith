import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { trackedTestFiles } from './tracked-tests.test-helper.mjs';

const WRITES = /\b(?:writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream)\(|(?<![=-])>>?\s*"?\$/;
// Unquoted, only shell parameters and uppercase env names count, so `$roll1 > $roll2` in Perl text does not (#920).
const HANDED = /process\.(?:argv|env)\b|"\$\{?[\w@*]|\$(?:[1-9@*{]|[A-Z][A-Z0-9_]*\b)/;

function joinedParts(node) {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return { parts: [node.left, node.right], separator: '' };
  }
  if (ts.isArrayLiteralExpression(node) && node.elements.length > 0) return { parts: node.elements, separator: '\n' };
  return undefined;
}

function stringText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('');
  if (ts.isParenthesizedExpression(node)) return stringText(node.expression);
  const joined = joinedParts(node);
  if (!joined) return undefined;
  const texts = joined.parts.map(stringText);
  return texts.includes(undefined) ? undefined : texts.join(joined.separator);
}

function programs(source) {
  const found = [];
  const visit = (node) => {
    const program = stringText(node);
    if (program === undefined) ts.forEachChild(node, visit);
    else found.push(program);
  };
  visit(ts.createSourceFile('scanned.ts', source, ts.ScriptTarget.Latest, false));
  return found;
}

function unsandboxedWritingFixture(source) {
  const writing = programs(source).some((program) => WRITES.test(program) && HANDED.test(program));
  return writing && !/\bfixtureSandbox\(/.test(source);
}

describe('unsandboxedWritingFixture', () => {
  it('finds the #430 stub: a program that writes to the path after --verdict-file', () => {
    const source = [
      'writeFileSync(stub,',
      "  \"const at = process.argv.indexOf('--verdict-file');\\n\" +",
      "  \"writeFileSync(process.argv[at + 1], 'planted');\\n\",",
      ');',
    ].join('\n');
    expect(unsandboxedWritingFixture(source)).toBe(true);
  });

  it('finds a shell stub that writes to its first argument', () => {
    expect(unsandboxedWritingFixture("writeLocalBin('tool', 'echo done > \"$1\"');")).toBe(true);
  });

  it('finds a shell stub that writes to its unquoted first argument (#920)', () => {
    expect(unsandboxedWritingFixture("writeLocalBin('tool', 'echo planted > $1');")).toBe(true);
  });

  it('finds a shell stub that writes to an unquoted environment variable (#920)', () => {
    expect(unsandboxedWritingFixture("writeLocalBin('tool', 'echo planted > $OUT');")).toBe(true);
  });

  it('leaves alone non-shell text whose comparison and lowercase variables look like a redirect (#920)', () => {
    expect(unsandboxedWritingFixture("const perl = '  if ($roll1 > $roll2) {';")).toBe(false);
  });

  it('accepts the same program run in a fixture sandbox', () => {
    const source = [
      "const sandbox = fixtureSandbox('bs-x-');",
      "writeFileSync(stub, \"writeFileSync(process.env.OUT, 'x');\");",
    ].join('\n');
    expect(unsandboxedWritingFixture(source)).toBe(false);
  });

  it('leaves alone a program that writes only to a path it names itself', () => {
    expect(unsandboxedWritingFixture("const test = \"writeFileSync('slow-started', '');\";")).toBe(false);
  });
});

// Slow on a busy machine, so it runs at collection, where no test timeout applies (#1412).
const findings = trackedTestFiles(['src', 'scripts'])
  // This file's own examples above are unsandboxed on purpose.
  .filter(({ path, text }) => path !== 'scripts/fixture-writes-sandboxed.test.mjs' && unsandboxedWritingFixture(text))
  .map(({ path }) => path);

describe('the test suite (#430)', () => {
  it('runs every fixture program that writes to a path it is handed in a fixture sandbox', () => {
    expect(
      findings,
      'These tests write a program that writes to a path it is handed, and run it where it can write anywhere. '
        + 'Build the fixture under fixtureSandbox(...).root and run it with that sandbox\'s env '
        + '(src/testing/fixture-sandbox.test-helper.ts), so a wrong path fails instead of overwriting a real file.',
    ).toEqual([]);
  });
});
