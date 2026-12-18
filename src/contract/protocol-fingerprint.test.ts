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
  return describeProtocol(file, 'PlatformProtocol');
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
  parserParameterOptional: describeSource(BASE.replace('parse(value: unknown)', 'parse(value?: unknown)')),
  constructible: describeSource(BASE.replace('  op: Op;', '  op: Op;\n  host: new (op: Op) => object;')),
  readonlyRecord: describeSource(BASE.replace("player: number }", "player: number; args: Record<string, unknown> }")),
};
const arrayParameter = describeSource(BASE.replace('parse(value: unknown)', 'parse(value: unknown, more: unknown[])'));
const restParameter = describeSource(BASE.replace('parse(value: unknown)', 'parse(value: unknown, ...more: unknown[])'));
const constructibleTakesMore = describeSource(BASE.replace('  op: Op;', '  op: Op;\n  host: new (op: Op, seat: number) => object;'));
let unresolved: unknown;
try {
  describeSource(`import type { Missing } from './nowhere.js';\n${BASE.replace('  op: Op;', '  op: Op;\n  missing: Missing;')}`);
} catch (error) {
  unresolved = error;
}
const EITHER_SNAPSHOT = `
type GameStateSnapshot = { seed: string } & ({ state: string; checkpoints?: never } | { state?: never; checkpoints: number[] });
interface PlatformProtocol {
  start: { snapshot?: GameStateSnapshot };
  saved: { snapshot: GameStateSnapshot | null };
}
`;
const eitherSnapshot = describeSource(EITHER_SNAPSHOT);
const eitherSnapshotInternals = describeSource(EITHER_SNAPSHOT.replace('checkpoints: number[]', 'checkpoints: string[]'));
const readonlyRecord = describeSource(BASE.replace("player: number }", "player: number; args: Readonly<Record<string, unknown>> }"));

describe('the platform protocol fingerprint (#1946)', () => {
  it.each([
    ['a field added to a shape', 'fieldAdded'],
    ['a required field turned optional', 'fieldOptional'],
    ['an op added to the vocabulary', 'opAdded'],
    ["a field added to a view's top level", 'viewFieldAdded'],
    ["a parameter added to the op parser", 'parserTakesMore'],
    ["the op parser's parameter turned optional", 'parserParameterOptional'],
    ['a constructor added to a shape', 'constructible'],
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

  it('stays for a change inside a snapshot that is a union of shapes, when a message carries it optionally or as null (#2033)', () => {
    expect(eitherSnapshotInternals).toBe(eitherSnapshot);
  });

  it('tells a rest parameter from an array parameter', () => {
    expect(restParameter).not.toBe(arrayParameter);
  });

  it("moves for a constructor's parameter added", () => {
    expect(constructibleTakesMore).not.toBe(variants.constructible);
  });

  it('refuses a shape whose type it cannot resolve, rather than reading it as any', () => {
    expect(String(unresolved)).toContain("Cannot find module './nowhere.js'");
  });

  it('reads a record and its read-only form as the same wire shape', () => {
    expect(readonlyRecord).toBe(variants.readonlyRecord);
  });
});
