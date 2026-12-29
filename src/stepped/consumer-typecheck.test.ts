import { describe, expect, it } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { posixRelative, toPosix } from '../cli/lib/posix-path.js';

// Links the files the program below compiles, so `--changed` runs this test when one changes; nothing loads.
const LINKED = import.meta.glob(['./*.ts', '../ui/host/*.ts', '../utils/*.ts', '../types/node-globals.d.ts', '../contract/rules-wire.json', '!./*.test.ts', '!../ui/host/*.test.ts', '!../utils/*.test.ts']);

const DIR = path.dirname(fileURLToPath(import.meta.url));
// A host page that frames a game's; named with /, as TypeScript names files on Windows too.
const HOST = toPosix(path.join(DIR, 'host.ts'));
const HOST_SOURCE = `import { framePage, type FromHost } from '../ui/host/index.js';
export const init: FromHost = { type: 'init', scheme: 'dark', firstTurnTip: true };
// @ts-expect-error The page ignores an init whose firstTurnTip is text.
export const refused: FromHost = { type: 'init', firstTurnTip: 'Pick a card.' };
export const game = framePage(() => null, 'https://game.example', (message) => {
  if (message.type === 'ready') game.post(init);
});
`;

// Flags match a Nuxt app's tsconfig, as Shufflewick Pub's play page compiles it (#2070)
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  verbatimModuleSyntax: true,
  types: [],
  noEmit: true,
};
const compiler = ts.createCompilerHost(options);
const readSource = compiler.getSourceFile.bind(compiler);
compiler.getSourceFile = (file, target, ...rest) => (file === HOST ? ts.createSourceFile(file, HOST_SOURCE, target) : readSource(file, target, ...rest));
// Built at the top of the file, where no test timeout applies.
const consumer = ts.createProgram([path.join(DIR, 'index.ts'), HOST], options, compiler);

describe('@boardsmith/engine/stepped and @boardsmith/engine/host in a browser app', () => {
  it('typechecks under a consumer\'s strict and noUncheckedIndexedAccess, with a host that frames a game page (#2070, #2192, #2229)', () => {
    const errors = ts.getPreEmitDiagnostics(consumer).map((d) => `${d.file ? path.basename(d.file.fileName) : ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
    expect(errors).toEqual([]);
  });

  it('compiles only the files linked above, none of them the page\'s UI (#2192)', () => {
    const compiled = consumer.getSourceFiles().filter((file) => file.fileName !== HOST && !consumer.isSourceFileDefaultLibrary(file));
    const unlinked = compiled.map(({ fileName }) => posixRelative(DIR, fileName)).filter((file) => !(file in LINKED) && !(`./${file}` in LINKED));
    expect(unlinked, 'A host compiles these files with @boardsmith/engine/stepped or @boardsmith/engine/host. Move what those need out of the page\'s UI, or link the file above.').toEqual([]);
  });
});
