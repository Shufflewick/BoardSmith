import { describe, expect, expectTypeOf, it } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import { toPosix } from '../cli/lib/posix-path.js';
import { fileURLToPath } from 'node:url';
import { createState, defineSchema, edit, perSeat, piece, value, zone, type PieceKind, type StateOf } from './index.js';

// Links the files the snippets below compile against, so `--changed` runs this test when it changes; nothing loads.
import.meta.glob(['./*.ts', '../types/node-globals.d.ts']);

const HERE = path.dirname(fileURLToPath(import.meta.url));
// TypeScript names every file with /, so the snippet is named that way to be recognised when asked for.
const SNIPPET = toPosix(path.join(HERE, 'cannot-infer.snippet.ts'));

function compile(text: string): string[] {
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true, skipLibCheck: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, language) => (file === SNIPPET ? ts.createSourceFile(file, text, language, true) : getSourceFile(file, language));
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (file) => file === SNIPPET || fileExists(file);
  const program = ts.createProgram([SNIPPET], options, host);
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}
// Built once, at the top of the file, where no test timeout applies.
const SELF_HOLDING = compile(`
import { piece, value, zone } from './index.js';
export const crate = piece({ label: value<string>(), inner: zone(() => crate) });
`);

describe('a game schema', () => {
  it('derives plain data types from pieces, zones, per-seat copies and values', () => {
    const card = piece({ rank: value<number>() });
    const truck = piece({ fuel: value<number>(), cargo: zone(card) });
    const schema = defineSchema({ trucks: zone(truck), scores: perSeat(value<number>()), log: value<string[]>() });
    expectTypeOf<StateOf<typeof schema>>().toEqualTypeOf<{
      trucks: Record<string, { fuel: number; cargo: Record<string, { rank: number }> }>;
      scores: Record<number, number>;
      log: string[];
    }>();
  });

  it('rejects a field that would not survive a JSON round trip', () => {
    interface WithOptional { x: number; y?: number }
    // @ts-expect-error a Date becomes a string in JSON
    defineSchema({ at: value<Date>() });
    // @ts-expect-error an optional field may hold undefined, which JSON drops
    defineSchema({ point: value<WithOptional>() });
    // @ts-expect-error a Map becomes {} in JSON
    defineSchema({ index: value<Map<string, number>>() });
    defineSchema({ point: value<{ x: number; y: number | null }>() });
  });

  it('declares a piece that holds its own kind once its interface is written', () => {
    interface Crate { label: string; inner: Record<string, Crate> }
    const crate: PieceKind<Crate> = piece({ label: value<string>(), inner: zone(() => crate) });
    const schema = defineSchema({ crates: zone(crate) });
    expectTypeOf<StateOf<typeof schema>>().toEqualTypeOf<{ crates: Record<string, Crate> }>();
  });

  it('says to write the interface when a piece holding its own kind cannot be inferred', () => {
    expect(SELF_HOLDING.join('\n')).toMatch(/write its interface and annotate the piece/);
  });

  it('keeps a tuple a tuple in the state and its draft', () => {
    const schema = defineSchema({ pair: value<[string, number]>() });
    const state = createState({ schema, seed: 's', seats: 1, setup: () => ({ pair: ['a', 1] }) });
    expectTypeOf(state.data.pair[0]).toEqualTypeOf<string>();
    edit(state, (draft) => {
      // @ts-expect-error a [string, number] tuple has two items
      draft.pair = ['b', 2, 3];
    });
  });
});
