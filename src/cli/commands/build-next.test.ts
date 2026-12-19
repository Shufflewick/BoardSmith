import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { buildProject } from './build.js';
import { ENGINE_REVISION, RULES_WIRE_MEMBERS, RULES_WIRE_VERSION } from '../../contract/index.js';
import { readDistDir } from '../lib/zip.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { parseNextManifest, type RulesWire } from '../../next/index.js';

// The builds below bundle these by path; this links the tests to them, loading nothing (#1415).
import.meta.glob(['../../next/*.ts', '../../next/examples/*.ts', '../../next/ui/*.{ts,vue}', '../../ui/theme.ts']);

const example = (file: string) => JSON.stringify(fileURLToPath(new URL(`../../next/examples/${file}`, import.meta.url)));

const repo = fileURLToPath(new URL('../../..', import.meta.url));

// No package version: the platform numbers a boardsmith/next game's versions (#2071).
function project(rules: string, config: Record<string, unknown> = {}, files: Record<string, string> = {}): string {
  const dir = tempTree('boardsmith-build-next-');
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'example', backend: 'table', description: 'An example.', ...config }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'example' }));
  mkdirSync(join(dir, 'src', 'ui'), { recursive: true });
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), rules);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  // A game installs vue, which its table page imports.
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
  return dir;
}

const pageScripts = (dir: string): string => {
  const assets = join(dir, 'dist', 'ui', 'assets');
  return readdirSync(assets).filter((file) => file.endsWith('.js')).map((file) => readFileSync(join(assets, file), 'utf8')).join('\n');
};

const printed = new Map<string, string>();

async function built(dir: string): Promise<Error | undefined> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await buildProject(dir, {});
    return undefined;
  } catch (thrown) {
    return thrown as Error;
  } finally {
    printed.set(dir, log.mock.calls.flat().join('\n'));
    log.mockRestore();
  }
}

const manifestOf = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'dist', 'manifest.json'), 'utf8'));

// Loads rules.js where time and chance throw, as a sandbox that hides them does; `sent` parses there, as a host's values arrive.
function inBareSandbox(dir: string): { wire: RulesWire; sent: (value: unknown) => unknown } {
  const context = createContext({ module: { exports: {} } });
  runInContext(
    `for (const [owner, key] of [[Math, 'random'], [Date, 'now']]) owner[key] = () => { throw new Error('rules.js called ' + key); };
     globalThis.Date = new Proxy(Date, { construct: (target, args) => { if (args.length === 0) throw new Error('rules.js read the clock'); return new target(...args); } });`,
    context,
  );
  runInContext(`(function (module, exports) {\n${readFileSync(join(dir, 'dist', 'rules', 'rules.js'), 'utf8')}\n})(module, module.exports);`, context);
  const parse = runInContext('JSON.parse', context) as (text: string) => unknown;
  return { wire: (context as { module: { exports: RulesWire } }).module.exports, sent: (value: unknown) => parse(JSON.stringify(value)) };
}

// Built once here, at collection, where no test timeout applies; building is the slow part (#363).
const board = `<script setup lang="ts">\nimport { useSeat } from ${JSON.stringify(join(repo, 'src/next/ui/index.ts'))};\nconst seat = useSeat();\n</script>\n<template><p class="tiny-board">{{ seat.moves.length }}</p></template>\n`;
const checkers = project(`export { checkers as game } from ${example('checkers.ts')};\n`, {}, { 'src/ui/Board.vue': board });
const checkersFailure = await built(checkers);
const cribbage = project(`export { cribbage as game } from ${example('cribbage.ts')};\n`, { firstTurnTip: '  Discard two cards to the crib.  ' });
const cribbageFailure = await built(cribbage);
const named = project(`export { checkers as game } from ${example('checkers.ts')};\n`, { displayName: 'Checkers' });
const namedFailure = await built(named);
const coloured = project(`export { checkers as game } from ${example('checkers.ts')};\n`, { playerOptions: { color: { type: 'color', label: 'Colour' } } });
const colouredFailure = await built(coloured);
const paged = project(`export { checkers as game } from ${example('checkers.ts')};\n`, {}, { 'index.html': '<!doctype html><title>Mine</title>' });
const pagedFailure = await built(paged);
const remembering = project(
  [
    `import { defineSchema, rulesFor, value } from ${JSON.stringify(fileURLToPath(new URL('../../next/index.ts', import.meta.url)))};`,
    'let cheers = 0;',
    'const rules = rulesFor(defineSchema({ tally: value<number>() }));',
    "const cheer = rules.move({ label: 'Cheer', who: () => 1 }).apply(({ draft }) => { cheers += 1; draft.tally = cheers; });",
    "export const game = rules.game({ name: 'Cheers', players: { min: 1, max: 1 }, setup: () => ({ tally: 0 }), moves: { cheer } });",
    '',
  ].join('\n'),
);
const rememberingFailure = await built(remembering);

describe('boardsmith build for a game written with boardsmith/next (#2052)', () => {
  it('derives the manifest from the game definition, with no version, which the platform assigns', () => {
    expect(checkersFailure).toBeUndefined();
    expect(manifestOf(checkers)).toMatchObject({ name: 'example', backend: 'table' });
    expect(parseNextManifest(manifestOf(checkers))).toEqual({ displayName: 'Checkers', playerCount: { min: 2, max: 2 }, engineRevision: ENGINE_REVISION, rulesWire: RULES_WIRE_VERSION });
    expect(manifestOf(checkers)).not.toHaveProperty('version');
    expect(cribbageFailure).toBeUndefined();
    expect(parseNextManifest(manifestOf(cribbage))).toMatchObject({
      gameOptions: [{ id: 'target', type: 'number', label: 'Points to win', default: 121, min: 61, max: 121, step: 60 }],
      firstTurnTip: 'Discard two cards to the crib.',
    });
    expect(printed.get(cribbage)).toContain('Building Cribbage...');
  });

  it('builds rules.js that exports the wire and plays with no clock, chance or module to load', () => {
    const { wire, sent } = inBareSandbox(checkers);
    expect(Object.keys(wire).sort()).toEqual([...RULES_WIRE_MEMBERS].sort());
    const { state, offers } = wire.setup({ seed: 'bundle', seats: 2, options: {} });
    expect(offers[1]!.moves.map(({ move }) => move)).toEqual(['move', 'endTurn']);
    const pieces = (state.data as { pieces: Record<string, { square: string }> }).pieces;
    const piece = Object.keys(pieces).find((id) => pieces[id]!.square === 'b6')!;
    const moved = wire.play(sent(state) as typeof state, { seat: 1, move: 'move', picks: { piece, path: ['a5'] }, step: 0 });
    expect(moved.ok && (moved.state.data as { pieces: typeof pieces }).pieces[piece]!.square).toBe('a5');
  });

  it('builds the table page around the board, as the platform uploads it', () => {
    const files = readDistDir(join(checkers, 'dist'));
    expect(new TextDecoder().decode(files.get('index.html'))).toContain('<title>Checkers</title>');
    expect(pageScripts(checkers)).toContain('tiny-board');
    expect(pageScripts(cribbage)).not.toContain('tiny-board');
    expect(pageScripts(cribbage)).toContain('bs-next-panel');
  });

  it('refuses an index.html of its own, which the built page would never show', () => {
    expect(pagedFailure?.message).toContain('whose table page BoardSmith builds itself');
  });

  it('refuses a boardsmith.json that states what the game definition states', () => {
    expect(namedFailure?.message).toContain('boardsmith.json declares "displayName", which this game states in its rules as `name`. Delete it from boardsmith.json.');
  });

  it('refuses table-engine settings a boardsmith/next game cannot use', () => {
    expect(colouredFailure?.message).toContain('boardsmith.json declares "playerOptions", but a game written with boardsmith/next has no per-player options yet.');
  });

  it('refuses rules that keep state in a module variable', () => {
    expect(rememberingFailure?.message).toContain('`cheers` is declared at module level and reassigned after the bundle loads');
  });
});
