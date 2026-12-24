import { describe, expect, it } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { posixRelative, toPosix } from '../cli/lib/posix-path.js';

// Links the files the program below compiles, so `--changed` runs this test when one changes; nothing loads.
const LINKED = import.meta.glob(['./*.ts', '../ui/hostChrome.ts', '../utils/*.ts', '../types/node-globals.d.ts', '../contract/rules-wire.json', '!./*.test.ts', '!../utils/*.test.ts']);

const DIR = path.dirname(fileURLToPath(import.meta.url));
// A host that posts to a table page, sending the init ShufflewickPub#1110 sent; named with /, as TypeScript names files on Windows too.
const HOST = toPosix(path.join(DIR, 'host.ts'));
const HOST_SOURCE = `import type { FrameHostMessage, FramePageMessage } from './index.js';
export const init: FrameHostMessage = { source: 'shufflewick', type: 'init', scheme: 'dark', firstTurnTip: true };
// @ts-expect-error The page ignores an init whose firstTurnTip is text.
export const refused: FrameHostMessage = { source: 'shufflewick', type: 'init', firstTurnTip: 'Pick a card.' };
export const ready: FramePageMessage['type'] = 'game_ready';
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

describe('boardsmith/stepped in a browser app', () => {
  it('typechecks under a consumer\'s strict and noUncheckedIndexedAccess, with a host that types its messages to a table page (#2070, #2192)', () => {
    const errors = ts.getPreEmitDiagnostics(consumer).map((d) => `${d.file ? path.basename(d.file.fileName) : ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
    expect(errors).toEqual([]);
  });

  it('compiles only the files linked above, none of them the page\'s UI (#2192)', () => {
    const compiled = consumer.getSourceFiles().filter((file) => file.fileName !== HOST && !consumer.isSourceFileDefaultLibrary(file));
    const unlinked = compiled.map(({ fileName }) => posixRelative(DIR, fileName)).filter((file) => !(file in LINKED) && !(`./${file}` in LINKED));
    expect(unlinked, 'boardsmith/stepped reaches these files, so a host compiles them. Move what it needs from UI code into src/stepped, or link the file above.').toEqual([]);
  });
});
