import { describe, expect, it } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

// Links the files the program below compiles (src/stepped and the utils and globals it imports), so `--changed` runs this test when one changes; nothing loads.
import.meta.glob(['./*.ts', '../utils/*.ts', '../types/node-globals.d.ts', '!./*.test.ts', '!../utils/*.test.ts']);

const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts');
// Built at the top of the file, where no test timeout applies; flags match a Nuxt app's tsconfig, as Shufflewick Pub's play page compiles it (#2070)
const consumer = ts.createProgram([ENTRY], {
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
});

describe('boardsmith/stepped in a browser app', () => {
  it('typechecks under a consumer\'s strict and noUncheckedIndexedAccess (#2070)', () => {
    const errors = ts.getPreEmitDiagnostics(consumer).map((d) => `${d.file ? path.basename(d.file.fileName) : ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
    expect(errors).toEqual([]);
  });
});
