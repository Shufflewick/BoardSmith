import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { Loader, Plugin as EsbuildPlugin } from 'esbuild';
import ts from 'typescript';

const LOADERS: Readonly<Record<string, Loader>> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
};

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false);

function namesItself(node: ts.ClassLikeDeclaration): boolean {
  return node.members.some((member) => hasModifier(member, ts.SyntaxKind.StaticKeyword)
    && member.name !== undefined && ts.isIdentifier(member.name) && member.name.text === 'name');
}

// The name JavaScript gives the class: its own, else the binding it is written into, which a minifier renames.
function sourceName(node: ts.ClassLikeDeclaration): string | undefined {
  if (node.name !== undefined) return node.name.text;
  const { parent } = node;
  if (ts.isClassDeclaration(node)) return hasModifier(node, ts.SyntaxKind.DefaultKeyword) ? 'default' : undefined;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(parent.left)) return parent.left.text;
  return undefined;
}

// A snapshot or a UI names a class as its source does; a getter, unlike a static block, lets an unused class be dropped, and before the closing brace it moves no column.
export function withClassNames(path: string, source: string): string {
  if (!source.includes('class')) return source;
  const inserts: { at: number; name: string }[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && !hasModifier(node, ts.SyntaxKind.DeclareKeyword) && !namesItself(node)) {
      const name = sourceName(node);
      if (name !== undefined) inserts.push({ at: node.end - 1, name });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true));
  let out = source;
  for (const { at, name } of inserts.sort((a, b) => b.at - a.at)) {
    out = `${out.slice(0, at)};static get name(){return ${JSON.stringify(name)}}${out.slice(at)}`;
  }
  return out;
}

// esbuild's keepNames would do this too, but it wraps every function it names, closures made on every op included (#2018).
export const classNamesPlugin: EsbuildPlugin = {
  name: 'boardsmith-class-names',
  setup(esbuildBuild) {
    const extensions = Object.keys(LOADERS).map((ext) => ext.slice(1)).join('|');
    esbuildBuild.onLoad({ filter: new RegExp(`\\.(${extensions})$`), namespace: 'file' }, (args) => ({
      contents: withClassNames(args.path, readFileSync(args.path, 'utf8')),
      loader: LOADERS[extname(args.path)],
    }));
  },
};
