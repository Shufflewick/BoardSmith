import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

import { describeProtocol } from './protocol-fingerprint.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';

const BASE = `
interface GameStateSnapshot { randomState: string; checkpoints: number[] }
interface PlayerGameState { phase: string; view: { cards: number[] } }
export type Op = { type: 'start' } | { type: 'action'; player: number };
export function parse(value: unknown): Op | undefined {
  return value === 'start' ? { type: 'start' } : undefined;
}
interface PlatformProtocol {
  op: Op;
  parse: typeof parse;
  envelope: { snapshot: GameStateSnapshot; views: PlayerGameState[] };
}
`;

const folder = tempTree('bs-protocol-');
let written = 0;

function describeSource(source: string): string {
  const file = join(folder, `protocol-${written++}.ts`);
  writeFileSync(file, source);
  return describeProtocol(file);
}

// Slow one-time setup lives here, where no test timeout applies: each description builds a TypeScript program.
const base = describeSource(BASE);
const variants = {
  fieldAdded: describeSource(BASE.replace("player: number }", "player: number; seat: number }")),
  fieldOptional: describeSource(BASE.replace("player: number }", "player?: number }")),
  opAdded: describeSource(BASE.replace("export type Op =", "export type Op = { type: 'undo' } |")),
  viewFieldAdded: describeSource(BASE.replace('phase: string;', 'phase: string; isMyTurn: boolean;')),
  parserTakesMore: describeSource(BASE.replace('parse(value: unknown)', 'parse(value: unknown, strict: boolean)')),
  renamed: describeSource(BASE.replaceAll('Op', 'TableOp')),
  aliasNotInterface: describeSource(BASE.replace("interface PlatformProtocol {", "type Envelope = { snapshot: GameStateSnapshot; views: PlayerGameState[] };\ninterface PlatformProtocol {").replace('envelope: { snapshot: GameStateSnapshot; views: PlayerGameState[] };', 'envelope: Envelope;')),
  parserBody: describeSource(BASE.replace("value === 'start' ?", "value === 'start' || value === 'go' ?")),
  snapshotInternals: describeSource(BASE.replace('checkpoints: number[]', 'checkpoints: string[]; nextDraws: number[]')),
  belowViewTopLevel: describeSource(BASE.replace('cards: number[]', 'cards: string[]; deck: number')),
  readonlyRecord: describeSource(BASE.replace("player: number }", "player: number; args: Record<string, unknown> }")),
};
const readonlyRecord = describeSource(BASE.replace("player: number }", "player: number; args: Readonly<Record<string, unknown>> }"));

describe('the platform protocol fingerprint (#1946)', () => {
  it.each([
    ['a field added to a shape', 'fieldAdded'],
    ['a required field turned optional', 'fieldOptional'],
    ['an op added to the vocabulary', 'opAdded'],
    ["a field added to a view's top level", 'viewFieldAdded'],
    ["a parameter added to the op parser", 'parserTakesMore'],
  ] as const)('moves for %s', (_change, variant) => {
    expect(variants[variant]).not.toBe(base);
  });

  it.each([
    ['a type renamed', 'renamed'],
    ['an interface written as a type alias', 'aliasNotInterface'],
    ["a change to the parser's body", 'parserBody'],
    ["a change inside the snapshot, which the platform stores without reading", 'snapshotInternals'],
    ["a change below a view's top level", 'belowViewTopLevel'],
  ] as const)('stays for %s', (_change, variant) => {
    expect(variants[variant]).toBe(base);
  });

  it('reads a record and its read-only form as the same wire shape', () => {
    expect(readonlyRecord).toBe(variants.readonlyRecord);
  });
});
