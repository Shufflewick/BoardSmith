import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { Loader, Plugin as EsbuildPlugin } from 'esbuild';
import ts from 'typescript';

const LOADERS: Readonly<Record<string, Loader>> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
};

function namesItself(node: ts.ClassLikeDeclaration): boolean {
  return node.members.some((member) => ts.getModifiers(member as ts.HasModifiers)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
    && member.name !== undefined && ts.isIdentifier(member.name) && member.name.text === 'name');
}

// Each named class answers its own `name`, so minifying cannot change what a snapshot or a UI calls it; a getter, unlike a static block, leaves an unused class free to be dropped.
export function withClassNames(path: string, source: string): string {
  if (!source.includes('class')) return source;
  const inserts: { at: number; name: string }[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name !== undefined
      && !ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) && !namesItself(node)) {
      inserts.push({ at: node.members.pos, name: node.name.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false));
  let out = source;
  for (const { at, name } of inserts.sort((a, b) => b.at - a.at)) {
    out = `${out.slice(0, at)}static get name(){return ${JSON.stringify(name)}}${out.slice(at)}`;
  }
  return out;
}

// esbuild's keepNames would do this too, but it wraps every function it names, closures made on every op included (#2018).
export const classNamesPlugin: EsbuildPlugin = {
  name: 'boardsmith-class-names',
  setup(esbuildBuild) {
    esbuildBuild.onLoad({ filter: /\.[cm]?[jt]sx?$/, namespace: 'file' }, (args) => ({
      contents: withClassNames(args.path, readFileSync(args.path, 'utf8')),
      loader: LOADERS[extname(args.path)],
    }));
  },
};
